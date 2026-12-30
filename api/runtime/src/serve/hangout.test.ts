// api/runtime/src/serve/hangout.test.ts
import { describe, expect, test } from '@jest/globals';
import { inMemoryWorld } from '../effects/in-memory.js';
import type { Relationship } from '../effects/ports.js';
import { InMemoryGameRepository } from '../state/in-memory.js';
import { createHangoutOutcomeHandler } from './hangout.js';

function makeRel(gameId: string, overrides: Partial<Relationship> = {}): Relationship {
  return {
    gameId,
    characterId: 'hana',
    trust: 10,
    familiarity: 50,
    alignment: 0,
    tension: 20,
    debt: 0,
    visibility: 15,
    status: 'acquaintance',
    posture: 'guarded',
    dailyVibe: 'calm',
    memory: [],
    flags: {},
    lastEncounterDay: 1,
    lastDecayDay: null,
    ...overrides,
  };
}

describe('POST /runtime/games/:gameId/hangout (clamped AI hangout boundary)', () => {
  async function setup(relOverrides: Partial<Relationship> = {}) {
    const games = new InMemoryGameRepository();
    const { gameId } = await games.startGame('p1');
    const world = inMemoryWorld();
    await world.clock.set(gameId, { day: 5, timeBlocks: 12 });
    await world.relationships.put(makeRel(gameId, relOverrides));
    const handler = createHangoutOutcomeHandler({
      games,
      clock: world.clock,
      relationships: world.relationships,
    });
    return { games, world, gameId, handler };
  }

  test('applies valid ±2 familiarity delta and daily_vibe without mutating status/posture/other axes', async () => {
    const { gameId, world, handler } = await setup();
    const res = await handler({
      playerId: 'p1',
      params: { gameId },
      body: { character_id: 'hana', familiarity_delta: 2, daily_vibe: 'warm' },
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      data: {
        characterId: 'hana',
        day: 5,
        requested: { familiarityDelta: 2, dailyVibe: 'warm' },
        applied: { familiarityDelta: 2, dailyVibe: 'warm' },
        relationship: { familiarity: 52, dailyVibe: 'warm' },
      },
    });
    const [stored] = await world.relationships.listForGame(gameId);
    expect(stored?.status).toBe('acquaintance');
    expect(stored?.posture).toBe('guarded');
    expect(stored?.trust).toBe(10);
    expect(stored?.lastEncounterDay).toBe(5);
  });

  test('clamps out-of-range deltas (±3, 2147483647) and respects 0..100 axis bounds', async () => {
    const { gameId, handler } = await setup({ familiarity: 99 });
    const res = await handler({
      playerId: 'p1',
      params: { gameId },
      body: { character_id: 'hana', familiarity_delta: 2147483647 },
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      data: {
        requested: { familiarityDelta: 2147483647 },
        applied: { familiarityDelta: 1 },
        relationship: { familiarity: 100 },
      },
    });

    const low = await setup({ familiarity: 1 });
    const resLow = await low.handler({
      playerId: 'p1',
      params: { gameId: low.gameId },
      body: { character_id: 'hana', familiarity_delta: -3 },
    });
    expect(resLow.status).toBe(200);
    expect(resLow.body).toMatchObject({
      success: true,
      data: {
        requested: { familiarityDelta: -3 },
        applied: { familiarityDelta: -1 },
        relationship: { familiarity: 0 },
      },
    });
  });
});

describe('POST /runtime/games/:gameId/hangout (validation, caps, and auth)', () => {
  async function setup(relOverrides: Partial<Relationship> = {}) {
    const games = new InMemoryGameRepository();
    const { gameId } = await games.startGame('p1');
    const world = inMemoryWorld();
    await world.clock.set(gameId, { day: 5, timeBlocks: 12 });
    await world.relationships.put(makeRel(gameId, relOverrides));
    const handler = createHangoutOutcomeHandler({
      games,
      clock: world.clock,
      relationships: world.relationships,
    });
    return { games, world, gameId, handler };
  }

  test('rejects unknown/forbidden keys (status, posture, trust, prompt) and invalid delta types with 400', async () => {
    const { gameId, handler } = await setup();
    for (const body of [
      { character_id: 'hana', familiarity_delta: 1, status: 'lover' },
      { character_id: 'hana', familiarity_delta: 1, posture: 'open' },
      { character_id: 'hana', familiarity_delta: 1, trust: 50 },
      { character_id: 'hana', familiarity_delta: 1, prompt: 'raw user prompt' },
      { character_id: 'hana', familiarity_delta: 1.5 },
      { character_id: 'hana', familiarity_delta: '2' },
      { character_id: 'hana', familiarity_delta: Number.NaN },
      { character_id: 'hana', daily_vibe: 'invalid_vibe' },
    ]) {
      const res = await handler({ playerId: 'p1', params: { gameId }, body });
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    }
  });

  test('enforces per-day cap with 409 and allows again next day', async () => {
    const { gameId, world, handler } = await setup();
    const first = await handler({
      playerId: 'p1',
      params: { gameId },
      body: { character_id: 'hana', familiarity_delta: -0, daily_vibe: 'playful' },
    });
    expect(first.status).toBe(200);

    const repeat = await handler({
      playerId: 'p1',
      params: { gameId },
      body: { character_id: 'hana', familiarity_delta: 1 },
    });
    expect(repeat.status).toBe(409);

    await world.clock.set(gameId, { day: 6, timeBlocks: 0 });
    const nextDay = await handler({
      playerId: 'p1',
      params: { gameId },
      body: { character_id: 'hana', familiarity_delta: 1 },
    });
    expect(nextDay.status).toBe(200);
  });

  test('returns 404 for another player game or missing relationship', async () => {
    const { gameId, handler } = await setup();
    const wrongPlayer = await handler({
      playerId: 'p2',
      params: { gameId },
      body: { character_id: 'hana', familiarity_delta: 1 },
    });
    expect(wrongPlayer.status).toBe(404);

    const missingChar = await handler({
      playerId: 'p1',
      params: { gameId },
      body: { character_id: 'marcus', familiarity_delta: 1 },
    });
    expect(missingChar.status).toBe(404);
  });

  test('supports vibe-only intent, missing body -> 400, and runInTransaction wrapper', async () => {
    const games = new InMemoryGameRepository();
    const { gameId } = await games.startGame('p1');
    const world = inMemoryWorld();
    await world.clock.set(gameId, { day: 5, timeBlocks: 12 });
    await world.relationships.put(makeRel(gameId, { flags: { hangout: 'legacy_non_object' } }));
    let txCalls = 0;
    const handler = createHangoutOutcomeHandler({
      games,
      runInTransaction: async (fn) => {
        txCalls += 1;
        return fn({ runs: games, clock: world.clock, relationships: world.relationships });
      },
    });

    const emptyBody = await handler({ playerId: 'p1', params: { gameId } });
    expect(emptyBody.status).toBe(400);
    expect(txCalls).toBe(0);

    const vibeOnly = await handler({
      playerId: 'p1',
      params: { gameId },
      body: { character_id: 'hana', daily_vibe: 'playful' },
    });
    expect(txCalls).toBe(1);
    expect(vibeOnly.status).toBe(200);
    expect(vibeOnly.body).toMatchObject({
      success: true,
      data: {
        requested: { familiarityDelta: undefined, dailyVibe: 'playful' },
        applied: { familiarityDelta: undefined, dailyVibe: 'playful' },
        relationship: { familiarity: 50, dailyVibe: 'playful' },
      },
    });
  });

  test('serializes concurrent direct-port requests so only one succeeds per day', async () => {
    const { gameId, world, handler } = await setup();
    const [r1, r2] = await Promise.all([
      handler({ playerId: 'p1', params: { gameId }, body: { character_id: 'hana', familiarity_delta: 2 } }),
      handler({ playerId: 'p1', params: { gameId }, body: { character_id: 'hana', familiarity_delta: 2 } }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const [stored] = await world.relationships.listForGame(gameId);
    expect(stored?.familiarity).toBe(52);
  });
});
