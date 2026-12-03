// api/runtime/src/resolve/precedence.test.ts
import { describe, expect, test } from '@jest/globals';
import type { EventCard } from '@las-flores/api-contracts';
import { inMemoryWorld } from '../effects/in-memory.js';
import type { Relationship } from '../effects/ports.js';
import { resolveNextBeat } from './precedence.js';

const rel: Relationship = {
  gameId: 'g1',
  characterId: 'hana',
  trust: 15,
  familiarity: 20,
  alignment: 5,
  tension: 10,
  debt: 0,
  visibility: 10,
  status: 'acquaintance',
  posture: 'open',
  dailyVibe: 'warm',
  memory: [],
  flags: {},
  lastEncounterDay: 1,
  lastDecayDay: null,
};

const card: EventCard = {
  slug: 'hana_date',
  category: 'mundane_date',
  character: 'hana',
  gate: { posture: ['open'] },
  weight: 1,
  scene_slug: 'hana_date_scene',
  cooldown_days: 1,
};

describe('resolveNextBeat precedence', () => {
  test('urgent thread interrupt > authored act > EventCard > hangout', async () => {
    const world = inMemoryWorld();
    await world.threads.put({
      gameId: 'g1',
      threadId: 'crisis_1',
      state: 'CRITICAL',
      clock: 85,
      canInterrupt: true,
      metadata: {},
      updatedDay: 3,
    });

    // 1. Interrupting thread wins over authored act and card
    const b1 = await resolveNextBeat({
      gameId: 'g1',
      day: 3,
      timeOfDay: 'day',
      relationship: rel,
      flags: new Set(),
      threads: world.threads,
      authoredActSceneSlug: 'act_1_scene',
      cards: [card],
    });
    expect(b1).toEqual({ kind: 'thread_interrupt', thread: expect.objectContaining({ threadId: 'crisis_1' }) });

    // Clear interrupting thread -> 2. Authored act wins over EventCard
    await world.threads.put({
      gameId: 'g1',
      threadId: 'crisis_1',
      state: 'RESOLVED',
      clock: 100,
      canInterrupt: true,
      metadata: {},
      updatedDay: 3,
    });
    const b2 = await resolveNextBeat({
      gameId: 'g1',
      day: 3,
      timeOfDay: 'day',
      relationship: rel,
      flags: new Set(),
      threads: world.threads,
      authoredActSceneSlug: 'act_1_scene',
      cards: [card],
    });
    expect(b2).toEqual({ kind: 'authored_act', sceneSlug: 'act_1_scene' });

    // No authored act -> 3. EventCard wins over hangout
    const b3 = await resolveNextBeat({
      gameId: 'g1',
      day: 3,
      timeOfDay: 'day',
      relationship: rel,
      flags: new Set(),
      threads: world.threads,
      cards: [card],
    });
    expect(b3).toEqual({ kind: 'event_card', card });

    // No eligible card -> 4. Hangout fallback
    const b4 = await resolveNextBeat({
      gameId: 'g1',
      day: 3,
      timeOfDay: 'day',
      relationship: rel,
      flags: new Set(),
      threads: world.threads,
      cards: [],
    });
    expect(b4).toEqual({ kind: 'hangout' });
  });

  test('returns undefined when hangout status is disallowed and nothing else matches', async () => {
    const world = inMemoryWorld();
    const beat = await resolveNextBeat({
      gameId: 'g1',
      day: 3,
      timeOfDay: 'day',
      relationship: { ...rel, status: 'stranger' },
      flags: new Set(),
      threads: world.threads,
      cards: [],
      hangoutAllowedStatuses: ['acquaintance', 'friend'],
    });
    expect(beat).toBeUndefined();
  });

  test('ranks interrupting threads by highest clock first, then threadId asc', async () => {
    const clockThreads = {
      listForGame: async () => [
        { gameId: 'g1', threadId: 't_a', state: 'ESCALATING' as const, clock: 70, canInterrupt: true, metadata: {}, updatedDay: 3 },
        { gameId: 'g1', threadId: 't_z', state: 'CRITICAL' as const, clock: 90, canInterrupt: true, metadata: {}, updatedDay: 3 },
      ],
    };
    const clockBeat = await resolveNextBeat({
      gameId: 'g1',
      day: 3,
      timeOfDay: 'day',
      flags: new Set(),
      threads: clockThreads,
    });
    expect(clockBeat).toEqual({ kind: 'thread_interrupt', thread: expect.objectContaining({ threadId: 't_z' }) });

    const tiedThreads = {
      listForGame: async () => [
        { gameId: 'g1', threadId: 't_c', state: 'CRITICAL' as const, clock: 90, canInterrupt: true, metadata: {}, updatedDay: 3 },
        { gameId: 'g1', threadId: 't_a', state: 'CRITICAL' as const, clock: 90, canInterrupt: true, metadata: {}, updatedDay: 3 },
        { gameId: 'g1', threadId: 't_b', state: 'ESCALATING' as const, clock: 70, canInterrupt: true, metadata: {}, updatedDay: 3 },
      ],
    };
    const tiedBeat = await resolveNextBeat({
      gameId: 'g1',
      day: 3,
      timeOfDay: 'day',
      flags: new Set(),
      threads: tiedThreads,
    });
    expect(tiedBeat).toEqual({ kind: 'thread_interrupt', thread: expect.objectContaining({ threadId: 't_a' }) });
  });

  test('skips hangout fallback when hangout was already recorded today', async () => {
    const world = inMemoryWorld();
    const beat = await resolveNextBeat({
      gameId: 'g1',
      day: 3,
      timeOfDay: 'day',
      relationship: { ...rel, flags: { hangout: { day: 3 } } },
      flags: new Set(),
      threads: world.threads,
      cards: [],
    });
    expect(beat).toBeUndefined();
  });
});
