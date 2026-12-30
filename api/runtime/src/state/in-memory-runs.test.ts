import { describe, expect, test } from '@jest/globals';
import { DIALOGUE_SCHEMA_VERSION, type DialogueDef } from '@las-flores/api-contracts';
import { inMemoryWorld } from '../effects/in-memory.js';
import { applyDialogueChoice } from '../resolve/dialogue.js';
import { createHangoutOutcomeHandler } from '../serve/hangout.js';
import { InMemoryDialogueProgressRepository, InMemoryGameFlagRepository, InMemoryGameRepository, InMemoryResolutionRepository } from './in-memory.js';

describe('in-memory runs', () => {
  const LOVER = { heroine: 'camila_santander', endingId: 'camila_santander_lover', kind: 'romance' as const };

  test('a returned run is detached: changing it does not change the stored one', async () => {
    const games = new InMemoryGameRepository();
    const { gameId } = await games.startGame('p');
    await games.recordEnding('p', gameId, LOVER);
    const done = await games.completeRun('p', gameId, true);
    done.ending!.heroine = 'nobody';
    (await games.listRuns('p'))[0].ending!.heroine = 'nobody';
    expect((await games.getGame('p', gameId))?.ending).toEqual(LOVER);
  });

  test('a scene pin and an abandon started together never leave a pin written after the end', async () => {
    const games = new InMemoryGameRepository();
    const resolutions = new InMemoryResolutionRepository(games);
    const { gameId } = await games.startGame('p');
    const pin = { playerId: 'p', gameId, sceneSlug: 's', artifactId: 'a', revisionId: 'r' };
    const results = await Promise.allSettled([games.abandonRun('p', gameId), resolutions.upsert(pin), resolutions.pinIfUnpinned(pin)]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'rejected']);
    expect(await resolutions.get('p', gameId)).toBeUndefined();
  });

  const setup = async () => {
    const games = new InMemoryGameRepository();
    const flags = new InMemoryGameFlagRepository(games);
    const progress = new InMemoryDialogueProgressRepository(games);
    const world = inMemoryWorld();
    const { gameId } = await games.startGame('p');
    const dialogue: DialogueDef = {
      schema_version: DIALOGUE_SCHEMA_VERSION, slug: 'd', title: 'D', start_node_id: 'a',
      nodes: {
        a: { id: 'a', type: 'narrator', text: 'A', choices: [{ id: 'go', text: 'Go', next_node_id: 'b' }] },
        b: { id: 'b', type: 'narrator', text: 'B', is_end: true, effects: { flag_set: { camila_santander_ending_lover: true } } },
      },
    };
    await world.relationships.put({
      gameId, characterId: 'hana', trust: 0, familiarity: 10, alignment: 0, tension: 0, debt: 0, visibility: 0, status: 'friend',
      posture: null, dailyVibe: null, memory: [], flags: {}, lastEncounterDay: null, lastDecayDay: null,
    });
    const hangout = createHangoutOutcomeHandler({ games, clock: world.clock, relationships: world.relationships });
    return {
      games, flags, progress, gameId,
      choose: () => applyDialogueChoice({ runs: games, flags, progress, world }, { dialogue, playerId: 'p', gameId, revisionId: 'r', choiceId: 'go' }),
      hangout: () => hangout({ playerId: 'p', params: { gameId }, body: { character_id: 'hana', familiarity_delta: 2 } }),
      familiarity: async () => (await world.relationships.listForGame(gameId))[0].familiarity,
    };
  };

  test('a choice that started first finishes before the run is abandoned; its ending is stored', async () => {
    const t = await setup();
    const [choice, abandoned] = await Promise.all([t.choose(), t.games.abandonRun('p', t.gameId)]);
    expect(choice.runEnding).toEqual(LOVER);
    expect(abandoned).toMatchObject({ status: 'abandoned', ending: LOVER });
  });

  test('a choice that comes after the abandon writes nothing, and a failed write releases the lock', async () => {
    const t = await setup();
    const [, choice] = await Promise.allSettled([t.games.abandonRun('p', t.gameId), t.choose()]);
    expect(choice).toMatchObject({ status: 'rejected', reason: { code: 'run_ended' } });
    expect((await t.flags.getTrueFlags('p', t.gameId)).size).toBe(0);
    expect(await t.progress.get('p', t.gameId, 'd')).toBeUndefined();
    expect((await t.games.abandonRun('p', t.gameId)).status).toBe('abandoned');
  });

  test('a hangout racing the abandon never writes after the end', async () => {
    const t = await setup();
    let familiarityAtEnd: number | undefined;
    const running = t.hangout();
    const abandoned = t.games.abandonRun('p', t.gameId).then(async () => { familiarityAtEnd = await t.familiarity(); });
    const [res] = await Promise.all([running, abandoned]);
    // Either order is valid; writing after the end is not.
    expect([200, 409]).toContain(res.status);
    expect(await t.familiarity()).toBe(familiarityAtEnd);
    expect(familiarityAtEnd).toBe(res.status === 200 ? 12 : 10);
  });

  test('runExclusive never overlaps for one run and does not block another', async () => {
    const games = new InMemoryGameRepository();
    let running = 0;
    let most = 0;
    const work = async () => { most = Math.max(most, ++running); await new Promise((r) => setTimeout(r, 1)); running--; };
    await Promise.all(Array.from({ length: 5 }, () => games.runExclusive('a', work)));
    expect(most).toBe(1);
    await games.runExclusive('a', () => games.runExclusive('b', async () => undefined));
  });
});
