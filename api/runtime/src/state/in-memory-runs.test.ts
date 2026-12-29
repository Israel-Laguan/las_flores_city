import { describe, expect, test } from '@jest/globals';
import { InMemoryGameRepository, InMemoryResolutionRepository } from './in-memory.js';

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
});
