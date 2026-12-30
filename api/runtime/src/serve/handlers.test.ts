import { describe, expect, test } from '@jest/globals';
import {
  DIALOGUE_SCHEMA_VERSION,
  createSceneDef,
  flag,
  not,
  sceneArtifactPayloadToJSON,
  stringifyDialogueArtifact,
  toComposedScene,
  type DialogueDef,
  type RevisionReader,
} from '@las-flores/api-contracts';
import { InMemoryArtifactReader, InMemoryRevisionManifestReader } from '../resolve/in-memory.js';
import { RevisionScopedLookup } from '../resolve/lookup.js';
import { stored } from '../resolve/test-support.js';
import {
  InMemoryDialogueProgressRepository,
  InMemoryGameFlagRepository,
  InMemoryGameRepository,
  InMemoryResolutionRepository,
} from '../state/in-memory.js';
import { InMemoryTelemetrySink } from '../telemetry/metrics.js';
import { inMemoryWorld } from '../effects/in-memory.js';
import { createDialogueChoiceHandler, createDialogueHandler } from './dialogues.js';
import {
  createAbandonGameHandler, createActiveGameHandler, createCompleteGameHandler, createGameHandler, createListGamesHandler,
} from './games.js';
import { createHangoutOutcomeHandler } from './hangout.js';
import { createLocationScenesHandler, createSceneHandler } from './scenes.js';
import { createSessionHandler } from './sessions.js';

describe('POST /runtime/sessions', () => {
  test('returns the active revision to pin; 503 when nothing is published', async () => {
    const active = { revision_id: 'r1', flipped_at: '2026-01-01T00:00:00.000Z' };
    const ok = await createSessionHandler({ revisions: { getActive: async () => active } as unknown as Pick<RevisionReader, 'getActive'> })({ playerId: 'p' });
    expect(ok).toEqual({ status: 200, body: { success: true, data: { revisionId: 'r1', flippedAt: active.flipped_at }, timestamp: expect.any(String) } });
    const none = await createSessionHandler({ revisions: { getActive: async () => undefined } as unknown as Pick<RevisionReader, 'getActive'> })({ playerId: 'p' });
    expect(none.status).toBe(503);
  });
});

describe('POST /runtime/games', () => {
  test('creates a game for the player', async () => {
    const games = new InMemoryGameRepository();
    const res = await createGameHandler({ games })({ playerId: 'p' });
    expect(res.status).toBe(201);
    const { gameId } = (res.body as { data: { gameId: string } }).data;
    expect(await games.getGame('p', gameId)).toBeDefined();
  });
});

describe('GET /runtime/games/:gameId/scenes/:slug', () => {
  const scene = {
    scene_slug: 's1',
    base: toComposedScene(createSceneDef({ id: 'c3000000-0000-4000-8000-000000000003', slug: 's1', title: 'T', description: 'D', location: 'a1b2c3d4-e5f6-7890-abcd-ef1234567001', weather: 'clear' })),
    layers: [{ slug: 'rainy', priority: 1, availability: flag('f1', true), ops: [{ op: 'set_weather' as const, weather: 'rain' as const }] }],
    flags: ['f1'], issues: [],
  };
  const art = stored('scene', 's1', JSON.stringify(sceneArtifactPayloadToJSON({ scene, district_weather: 'clear' })));
  const setup = async () => {
    const games = new InMemoryGameRepository();
    const flags = new InMemoryGameFlagRepository(games);
    const artifacts = new InMemoryArtifactReader();
    artifacts.add(art);
    const revisions = new InMemoryRevisionManifestReader();
    revisions.add('r1', [art]);
    const world = inMemoryWorld();
    const handler = createSceneHandler({ games, flags, threads: world.threads, lookup: new RevisionScopedLookup({ revisions, artifacts }) });
    const { gameId } = await games.startGame('p');
    return { handler, flags, gameId, revisions, artifacts, world };
  };
  const req = (gameId: string, slug = 's1', rev: string | undefined = 'r1') => ({ playerId: 'p', params: { gameId, slug }, headers: rev ? { 'x-revision-id': rev } : {} });

  test('scene entry returns eligible interruptions', async () => {
    const { handler, gameId, world } = await setup();
    await world.threads.put({ gameId, threadId: 'hot', state: 'CRITICAL', clock: 80, canInterrupt: true, metadata: {}, updatedDay: 1 });
    await world.threads.put({ gameId, threadId: 'hidden', state: 'CRITICAL', clock: 80, canInterrupt: false, metadata: {}, updatedDay: 1 });
    const response = await handler(req(gameId));
    expect((response.body as { data: { interruptingThreads: { threadId: string }[] } }).data.interruptingThreads.map((t) => t.threadId)).toEqual(['hot']);
  });

  test('resolves per game flags against the pinned revision', async () => {
    const { handler, flags, gameId } = await setup();
    const before = await handler(req(gameId));
    expect((before.body as { data: { scene: { weather: string } } }).data.scene.weather).toBe('clear');
    await flags.setFlag('p', gameId, 'f1');
    const after = await handler(req(gameId));
    expect((after.body as { data: { scene: { weather: string } } }).data.scene.weather).toBe('rain');
  });

  test('each pinned revision resolves its own artifact for the same slug', async () => {
    const { handler, gameId, revisions, artifacts } = await setup();
    const v2 = stored('scene', 's1', JSON.stringify(sceneArtifactPayloadToJSON({ scene: { ...scene, base: { ...scene.base, title: 'Second' } }, district_weather: 'clear' })));
    artifacts.add(v2);
    revisions.add('r2', [v2]);
    const title = async (rev: string) => ((await handler(req(gameId, 's1', rev))).body as { data: { scene: { title: string } } }).data.scene.title;
    expect([await title('r1'), await title('r2')]).toEqual(['T', 'Second']);
  });

  test('success envelope carries a timestamp', async () => {
    const res = await createGameHandler({ games: new InMemoryGameRepository() })({ playerId: 'p' });
    expect(typeof (res.body as { timestamp: unknown }).timestamp).toBe('string');
  });

  test('error mapping: bad id 400, no header 400, other player 404, unknown revision 409, unknown slug 404', async () => {
    const { handler, gameId } = await setup();
    expect((await handler(req('nope'))).status).toBe(400);
    expect((await handler(req(gameId, 's1', ''))).status).toBe(400);
    expect((await handler({ ...req(gameId), playerId: 'other' })).status).toBe(404);
    expect((await handler(req(gameId, 's1', 'r9'))).status).toBe(409);
    expect((await handler(req(gameId, 'zzz'))).status).toBe(404);
  });

  test('scene pinning persists pinnedCast on first entry and preserves it on re-entry (SC-507)', async () => {
    const baseWithCast = toComposedScene(
      createSceneDef({
        id: 'c3000000-0000-4000-8000-000000000004',
        slug: 's_pin',
        title: 'Pinned',
        description: 'D',
        location: 'a1b2c3d4-e5f6-7890-abcd-ef1234567001',
        weather: 'clear',
        role_slots: [{ slot_id: 'lead', cast: 'camila', position: 'left' }],
      }),
    );
    const pinScene = {
      scene_slug: 's_pin',
      base: baseWithCast,
      layers: [{ slug: 'recast', priority: 1, availability: flag('f_recast', true), ops: [{ op: 'cast_slot' as const, slot_id: 'lead', cast: 'ana' }] }],
      flags: ['f_recast'],
      issues: [],
    };
    const pinArt = stored('scene', 's_pin', JSON.stringify(sceneArtifactPayloadToJSON({ scene: pinScene, district_weather: 'clear' })));
    const games = new InMemoryGameRepository();
    const flags = new InMemoryGameFlagRepository(games);
    const resolutions = new InMemoryResolutionRepository(games);
    const artifacts = new InMemoryArtifactReader();
    artifacts.add(pinArt);
    const revisions = new InMemoryRevisionManifestReader();
    revisions.add('r1', [pinArt]);
    const world = inMemoryWorld();
    const telemetry = new InMemoryTelemetrySink();
    const handler = createSceneHandler({
      games,
      flags,
      threads: world.threads,
      lookup: new RevisionScopedLookup({ revisions, artifacts }),
      resolutions,
      telemetry,
    });
    const { gameId } = await games.startGame('p');

    const first = await handler(req(gameId, 's_pin', 'r1'));
    expect(first.status).toBe(200);
    expect((first.body as { data: { pinnedCast: Record<string, string> } }).data.pinnedCast).toEqual({ lead: 'camila' });

    await flags.setFlag('p', gameId, 'f_recast');
    const second = await handler(req(gameId, 's_pin', 'r1'));
    expect((second.body as { data: { scene: { role_slots: { cast: string }[] }; pinnedCast: Record<string, string> } }).data.pinnedCast).toEqual({ lead: 'camila' });
    expect((second.body as { data: { scene: { role_slots: { cast: string }[] } } }).data.scene.role_slots[0].cast).toBe('camila');
    expect(telemetry.countByType('scene_resolved')).toBe(2);
  });
});

describe('GET /runtime/games/:gameId/locations/:locationId/scenes (SC-E9 P0a)', () => {
  const LOC = 'a1b2c3d4-e5f6-7890-abcd-ef1234567001';
  const OTHER = 'a1b2c3d4-e5f6-7890-abcd-ef1234567002';
  const sceneArt = (slug: string, id: string, location: string) => stored('scene', slug, JSON.stringify(sceneArtifactPayloadToJSON({
    scene: { scene_slug: slug, base: toComposedScene(createSceneDef({ id, slug, title: 'T', description: 'D', location })), layers: [], flags: [], issues: [] },
    district_weather: 'clear',
  })));
  const setup = async () => {
    const games = new InMemoryGameRepository();
    const artifacts = new InMemoryArtifactReader();
    const revisions = new InMemoryRevisionManifestReader();
    const arts = [
      sceneArt('s_b', 'c3000000-0000-4000-8000-000000000011', LOC),
      sceneArt('s_a', 'c3000000-0000-4000-8000-000000000012', LOC),
      sceneArt('s_other', 'c3000000-0000-4000-8000-000000000013', OTHER),
    ];
    arts.forEach((a) => artifacts.add(a));
    revisions.add('r1', arts);
    const handler = createLocationScenesHandler({ games, lookup: new RevisionScopedLookup({ revisions, artifacts }) });
    const { gameId } = await games.startGame('p');
    return { handler, gameId };
  };
  const req = (gameId: string, locationId = LOC, rev: string | undefined = 'r1') =>
    ({ playerId: 'p', params: { gameId, locationId }, headers: rev ? { 'x-revision-id': rev } : {} });
  const scenesOf = (res: { body: unknown }) => (res.body as { data: { scenes: string[] } }).data.scenes;

  test('lists every scene at the location, sorted; other locations excluded', async () => {
    const { handler, gameId } = await setup();
    expect(scenesOf(await handler(req(gameId)))).toEqual(['s_a', 's_b']);
    expect(scenesOf(await handler(req(gameId, OTHER)))).toEqual(['s_other']);
    expect(scenesOf(await handler(req(gameId, OTHER.toUpperCase())))).toEqual(['s_other']);
  });

  test('a location with no runtime scene is an empty list, not an error', async () => {
    const { handler, gameId } = await setup();
    const res = await handler(req(gameId, 'a1b2c3d4-e5f6-7890-abcd-ef12345670ff'));
    expect(res.status).toBe(200);
    expect(scenesOf(res)).toEqual([]);
  });

  test('error mapping: bad ids 400, no pin 400, other player 404, unknown revision 409', async () => {
    const { handler, gameId } = await setup();
    expect((await handler(req('nope'))).status).toBe(400);
    expect((await handler(req(gameId, 'not-a-uuid'))).status).toBe(400);
    expect((await handler(req(gameId, LOC, ''))).status).toBe(400);
    expect((await handler({ ...req(gameId), playerId: 'other' })).status).toBe(404);
    expect((await handler(req(gameId, LOC, 'r9'))).status).toBe(409);
  });
});

describe('Dialogue runtime handlers (SC-504 / SC-505 / SC-506)', () => {
  test('root gates that close part-way do not end a run in progress, but do block a restart', async () => {
    const once: DialogueDef = {
      schema_version: DIALOGUE_SCHEMA_VERSION, slug: 'once', title: 'O', start_node_id: 'n1', condition: not(flag('met', true)),
      nodes: {
        n1: { id: 'n1', type: 'narrator', text: '1', choices: [{ id: 'c1', text: 'a', next_node_id: 'n2', effects: { flag_set: { met: true } } }] },
        n2: { id: 'n2', type: 'narrator', text: '2', choices: [{ id: 'c2', text: 'b', next_node_id: 'n3' }] },
        n3: { id: 'n3', type: 'narrator', text: '3', is_end: true },
      },
    };
    const art = stored('dialogue', 'once', stringifyDialogueArtifact({ dialogue: once, flags: ['met'] }));
    const games = new InMemoryGameRepository();
    const ports = { runs: games, flags: new InMemoryGameFlagRepository(games), progress: new InMemoryDialogueProgressRepository(games) };
    const artifacts = new InMemoryArtifactReader();
    artifacts.add(art);
    const revisions = new InMemoryRevisionManifestReader();
    revisions.add('r1', [art]);
    const lookup = new RevisionScopedLookup({ revisions, artifacts });
    const { gameId } = await games.startGame('p');
    const req = { playerId: 'p', params: { gameId, slug: 'once' }, headers: { 'x-revision-id': 'r1' } };
    const get = async () => ((await createDialogueHandler({ games, ...ports, lookup })(req)).body as { data: { available: boolean; currentNode: { id: string } } }).data;
    const choose = (choiceId: string) => createDialogueChoiceHandler({ games, lookup, ports })({ ...req, body: { choiceId } });

    expect((await get()).available).toBe(true);
    await choose('c1');
    expect(await get()).toMatchObject({ available: true, currentNode: { id: 'n2' } });
    await choose('c2');
    expect((await get()).available).toBe(false);
  });

  const dlg: DialogueDef = {
    schema_version: DIALOGUE_SCHEMA_VERSION,
    slug: 'd1',
    title: 'D1',
    start_node_id: 'n1',
    nodes: {
      n1: {
        id: 'n1',
        type: 'character',
        speaker_id: 'camila',
        text: 'Start',
        choices: [
          { id: 'c1', text: 'Open', next_node_id: 'n2', time_block_cost: 2, effects: { flag_set: { did_open: true } } },
          { id: 'c_locked', text: 'Locked', next_node_id: 'n2', condition: flag('has_key', true) },
        ],
      },
      n2: { id: 'n2', type: 'character', speaker_id: 'camila', text: 'End', is_end: true },
    },
  };

  test('serves dialogue with X-Revision-Id, rejects unreachable choice 409, and applies valid choice', async () => {
    const art = stored('dialogue', 'd1', stringifyDialogueArtifact({ dialogue: dlg, flags: ['did_open', 'has_key'] }));
    const games = new InMemoryGameRepository();
    const flags = new InMemoryGameFlagRepository(games);
    const progress = new InMemoryDialogueProgressRepository(games);
    const world = inMemoryWorld();
    const artifacts = new InMemoryArtifactReader();
    artifacts.add(art);
    const revisions = new InMemoryRevisionManifestReader();
    revisions.add('r1', [art]);
    const lookup = new RevisionScopedLookup({ revisions, artifacts });
    const telemetry = new InMemoryTelemetrySink();

    const speakers = async (slugs: readonly string[]) => Object.fromEntries(slugs.map((s) => [s, { name: s }]));
    const getHandler = createDialogueHandler({ games, flags, progress, lookup, speakers, telemetry });
    const chooseHandler = createDialogueChoiceHandler({ games, lookup, ports: { runs: games, flags, progress, world }, telemetry });
    const { gameId } = await games.startGame('p');

    const missingPin = await getHandler({ playerId: 'p', params: { gameId, slug: 'd1' }, headers: {} });
    expect(missingPin.status).toBe(400);

    const initial = await getHandler({ playerId: 'p', params: { gameId, slug: 'd1' }, headers: { 'x-revision-id': 'r1' } });
    expect(initial.status).toBe(200);
    expect((initial.body as { data: { availableChoices: { id: string }[] } }).data.availableChoices.map((c) => c.id)).toEqual(['c1']);
    expect((initial.body as { data: { speakers: unknown } }).data.speakers).toEqual({ camila: { name: 'camila' } });

    const locked = await chooseHandler({
      playerId: 'p',
      params: { gameId, slug: 'd1' },
      headers: { 'x-revision-id': 'r1' },
      body: { choiceId: 'c_locked' },
    });
    expect(locked.status).toBe(409);

    const okRes = await chooseHandler({
      playerId: 'p',
      params: { gameId, slug: 'd1' },
      headers: { 'x-revision-id': 'r1' },
      body: { choiceId: 'c1' },
    });
    expect(okRes.status).toBe(200);
    expect((okRes.body as { data: { nextNode: { id: string }; appliedFlags: string[] } }).data.nextNode.id).toBe('n2');
    expect((okRes.body as { data: { appliedFlags: string[] } }).data.appliedFlags).toEqual(['did_open']);
    expect(await world.clock.get(gameId)).toEqual({ day: 1, timeBlocks: 2 });
    expect(telemetry.countByType('dialogue_resolved')).toBe(1);
    expect(telemetry.countByType('dialogue_choice_applied')).toBe(1);

    // Finished: served from the start again, marked as a restart, and only restarted when the client says so.
    const again = await getHandler({ playerId: 'p', params: { gameId, slug: 'd1' }, headers: { 'x-revision-id': 'r1' } });
    expect((again.body as { data: object }).data).toMatchObject({ restart: true, currentNode: { id: 'n1' } });
    const choose = (body: object) => chooseHandler({ playerId: 'p', params: { gameId, slug: 'd1' }, headers: { 'x-revision-id': 'r1' }, body: { choiceId: 'c1', currentNodeId: 'n1', ...body } });
    expect((await choose({})).status).toBe(409);
    expect((await choose({ restart: true })).status).toBe(200);
  });
});

describe('finished runs', () => {
  const LOVER = { heroine: 'camila_santander', endingId: 'camila_santander_lover', kind: 'romance' as const };
  const dialogue: DialogueDef = {
    schema_version: DIALOGUE_SCHEMA_VERSION, slug: 'd1', title: 'D1', start_node_id: 'a',
    nodes: {
      a: { id: 'a', type: 'narrator', text: 'A', choices: [{ id: 'go', text: 'Go', next_node_id: 'b', time_block_cost: 3, effects: { flag_set: { went: true } } }] },
      b: { id: 'b', type: 'narrator', text: 'B', is_end: true },
    },
  };
  const scene = {
    scene_slug: 's1',
    base: toComposedScene(createSceneDef({ id: 'c3000000-0000-4000-8000-000000000003', slug: 's1', title: 'T', description: 'D', location: 'a1b2c3d4-e5f6-7890-abcd-ef1234567001', weather: 'clear' })),
    layers: [], flags: [], issues: [],
  };
  const setup = async () => {
    const games = new InMemoryGameRepository();
    const flags = new InMemoryGameFlagRepository(games);
    const progress = new InMemoryDialogueProgressRepository(games);
    const resolutions = new InMemoryResolutionRepository(games);
    const world = inMemoryWorld();
    const arts = [
      stored('dialogue', 'd1', stringifyDialogueArtifact({ dialogue, flags: ['went'] })),
      stored('scene', 's1', JSON.stringify(sceneArtifactPayloadToJSON({ scene, district_weather: 'clear' }))),
    ];
    const artifacts = new InMemoryArtifactReader();
    arts.forEach((a) => artifacts.add(a));
    const revisions = new InMemoryRevisionManifestReader();
    revisions.add('r1', arts);
    const lookup = new RevisionScopedLookup({ revisions, artifacts });
    const { gameId } = await games.startGame('p');
    const req = (slug?: string, body?: Record<string, unknown>) => ({ playerId: 'p', params: { gameId, slug }, headers: { 'x-revision-id': 'r1' }, body });
    return {
      games, flags, progress, resolutions, world, gameId, req,
      choose: () => createDialogueChoiceHandler({ games, lookup, ports: { runs: games, flags, progress, world } })(req('d1', { choiceId: 'go' })),
      read: () => createDialogueHandler({ games, flags, progress, lookup })(req('d1')),
      enter: () => createSceneHandler({ games, flags, threads: world.threads, lookup, resolutions })(req('s1')),
      hangout: () => createHangoutOutcomeHandler({ games, clock: world.clock, relationships: world.relationships })(req(undefined, { character_id: 'hana', familiarity_delta: 1 })),
    };
  };

  test.each([
    ['at its ending', 'run_ending_reached', async (g: InMemoryGameRepository, id: string) => g.recordEnding('p', id, LOVER)],
    ['completed', 'run_ended', async (g: InMemoryGameRepository, id: string) => { await g.recordEnding('p', id, LOVER); await g.completeRun('p', id, false); }],
    ['abandoned', 'run_ended', async (g: InMemoryGameRepository, id: string) => { await g.abandonRun('p', id); }],
  ])('a run %s refuses dialogue and hangout writes but can still be read', async (_name, error, finish) => {
    const t = await setup();
    await finish(t.games, t.gameId);
    for (const write of [t.choose, t.hangout]) expect(await write()).toMatchObject({ status: 409, body: { error } });
    expect((await t.read()).status).toBe(200);
    expect((await t.enter()).status).toBe(200);
    expect((await t.flags.getTrueFlags('p', t.gameId)).size).toBe(0);
    expect(await t.world.clock.get(t.gameId)).toEqual({ day: 1, timeBlocks: 0 });
    expect(await t.progress.get('p', t.gameId, 'd1')).toBeUndefined();
    expect(await t.resolutions.get('p', t.gameId)).toBeUndefined();
  });

  test('lifecycle endpoints: second start 409, unproven ending 409, retry 200, foreign run 404', async () => {
    const { games, gameId, req } = await setup();
    const complete = createCompleteGameHandler({ games });
    expect(await createGameHandler({ games })(req())).toMatchObject({ status: 409, body: { error: 'active_run_exists' } });
    expect(await complete(req(undefined, { canon: true, ending: LOVER }))).toMatchObject({ status: 409, body: { error: 'ending_not_reached' } });
    expect((await complete(req(undefined, {}))).status).toBe(400);
    await games.recordEnding('p', gameId, LOVER);
    expect((await complete({ ...req(undefined, { canon: true }), playerId: 'other' })).status).toBe(404);
    const done = await complete(req(undefined, { canon: true }));
    expect(done).toMatchObject({ status: 200, body: { data: { run: { gameId, status: 'completed', canon: true } } } });
    expect((await complete(req(undefined, { canon: true }))).status).toBe(200);
    expect(await complete(req(undefined, { canon: false }))).toMatchObject({ status: 409, body: { error: 'run_ended' } });
    expect((await createAbandonGameHandler({ games })(req())).status).toBe(409);
    expect((await createActiveGameHandler({ games })(req())).body).toMatchObject({ data: { run: null } });
    const listed = (await createListGamesHandler({ games })(req())).body as { data: { runs: object[] } };
    expect(listed.data.runs).toHaveLength(1);
    expect(listed.data.runs[0]).not.toHaveProperty('playerId');
    expect((await createListGamesHandler({ games })({ playerId: 'other' })).body).toMatchObject({ data: { runs: [] } });
  });
});
