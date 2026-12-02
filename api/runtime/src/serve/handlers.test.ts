import { describe, expect, test } from '@jest/globals';
import { createSceneDef, flag, sceneArtifactPayloadToJSON, toComposedScene, type RevisionReader } from '@las-flores/api-contracts';
import { InMemoryArtifactReader, InMemoryRevisionManifestReader } from '../resolve/in-memory.js';
import { RevisionScopedLookup } from '../resolve/lookup.js';
import { stored } from '../resolve/test-support.js';
import { InMemoryGameFlagRepository, InMemoryGameRepository } from '../state/in-memory.js';
import { inMemoryWorld } from '../effects/in-memory.js';
import { createGameHandler } from './games.js';
import { createSceneHandler } from './scenes.js';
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
});
