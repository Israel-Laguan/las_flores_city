// api/runtime/src/resolve/event-card.test.ts
import { describe, expect, test } from '@jest/globals';
import { flag, type EventCard } from '@las-flores/api-contracts';
import type { Relationship } from '../effects/ports.js';
import { pickEventCard } from './event-card.js';

const rel: Relationship = {
  gameId: 'g1',
  characterId: 'hana',
  trust: 20,
  familiarity: 30,
  alignment: 10,
  tension: 40,
  debt: 0,
  visibility: 25,
  status: 'acquaintance',
  posture: 'guarded',
  dailyVibe: 'tense',
  memory: [],
  flags: {},
  lastEncounterDay: 2,
  lastDecayDay: null,
};

const cardA: EventCard = {
  slug: 'card_a',
  category: 'conflict',
  character: 'hana',
  gate: { posture: ['guarded'], axes: { tension: { min: 30 } } },
  weight: 2,
  scene_slug: 'hana_conflict_a',
  cooldown_days: 5,
};

const cardB: EventCard = {
  slug: 'card_b',
  category: 'reconciliation',
  character: 'hana',
  gate: { posture: ['guarded'] },
  weight: 3,
  scene_slug: 'hana_reconcile_b',
  cooldown_days: 3,
};

const otherCharCard: EventCard = {
  slug: 'card_other',
  category: 'mundane_date',
  character: 'marcus',
  gate: {},
  weight: 10,
  scene_slug: 'marcus_date',
  cooldown_days: 0,
};

describe('pickEventCard', () => {
  test('filters by character, gate, and cooldown and is deterministic regardless of card order', () => {
    const p1 = pickEventCard([cardA, cardB, otherCharCard], {
      gameId: 'g1',
      day: 10,
      relationship: rel,
      timeOfDay: 'night',
      flags: new Set(),
    });
    const p2 = pickEventCard([otherCharCard, cardB, cardA], {
      gameId: 'g1',
      day: 10,
      relationship: rel,
      timeOfDay: 'night',
      flags: new Set(),
    });
    expect(p1).toBeDefined();
    expect(p1?.slug).toBe(p2?.slug);
    expect(p1?.character).toBe('hana');

    expect(
      pickEventCard([otherCharCard], { gameId: 'g1', day: 10, relationship: rel, timeOfDay: 'night', flags: new Set() }),
    ).toBeUndefined();
    expect(
      pickEventCard([cardA], {
        gameId: 'g1',
        day: 10,
        relationship: { ...rel, posture: 'open' },
        timeOfDay: 'night',
        flags: new Set(),
      }),
    ).toBeUndefined();
    expect(
      pickEventCard([cardA], {
        gameId: 'g1',
        day: 10,
        relationship: { ...rel, tension: 10 },
        timeOfDay: 'night',
        flags: new Set(),
      }),
    ).toBeUndefined();
  });

  test('reads relationship meters where they are stored (flags.meters)', () => {
    const card: EventCard = { ...cardB, gate: { meters: { bond: { min: 10 } } } };
    const ctx = { gameId: 'g1', day: 10, timeOfDay: 'day' as const, flags: new Set<string>() };
    expect(pickEventCard([card], { ...ctx, relationship: rel })).toBeUndefined();
    expect(pickEventCard([card], { ...ctx, relationship: { ...rel, flags: { meters: { bond: 10 } } } })?.slug).toBe('card_b');
  });

  test('rejects characterId/relationship mismatch and non-positive total weight', () => {
    expect(() =>
      pickEventCard([cardA], {
        gameId: 'g1',
        day: 10,
        characterId: 'marcus',
        relationship: rel,
        timeOfDay: 'day',
        flags: new Set(),
      }),
    ).toThrow(/does not match relationship/);

    expect(() =>
      pickEventCard([{ ...cardA, weight: 0 }], {
        gameId: 'g1',
        day: 10,
        relationship: rel,
        timeOfDay: 'day',
        flags: new Set(),
      }),
    ).toThrow(/positive safe integer/);
  });

  test('handles weights exceeding 2^32 without making lighter cards unreachable', () => {
    const heavy: EventCard = { ...cardA, slug: 'a_heavy', weight: 2 ** 32 };
    const light: EventCard = { ...cardB, slug: 'z_light', weight: 2 ** 32 };
    const picked = new Set<string>();
    for (let day = 1; day <= 20; day++) {
      const c = pickEventCard([heavy, light], { gameId: 'g1', day, relationship: rel, timeOfDay: 'day', flags: new Set() });
      if (c) picked.add(c.slug);
    }
    expect(picked).toEqual(new Set(['a_heavy', 'z_light']));
  });

  test('respects cooldown_days', () => {
    const picked = pickEventCard([cardA, cardB], {
      gameId: 'g1',
      day: 10,
      relationship: rel,
      timeOfDay: 'day',
      flags: new Set(),
      lastPlayedDayByCard: new Map([['card_a', 7], ['card_b', 8]]),
    });
    expect(picked).toBeUndefined();

    const ready = pickEventCard([cardA, cardB], {
      gameId: 'g1',
      day: 11,
      relationship: rel,
      timeOfDay: 'day',
      flags: new Set(),
      lastPlayedDayByCard: new Map([['card_a', 7], ['card_b', 8]]),
    });
    expect(ready?.slug).toBe('card_b');
  });

  test('supports character-agnostic and flag-gated cards', () => {
    const genericCard: EventCard = {
      slug: 'rainy_evening_chat',
      category: 'vulnerability',
      gate: { when: flag('met_at_bar', true) },
      weight: 1,
      scene_slug: 'generic_chat',
      cooldown_days: 0,
    };
    expect(
      pickEventCard([genericCard], { gameId: 'g1', day: 5, relationship: rel, timeOfDay: 'night', flags: new Set() }),
    ).toBeUndefined();
    expect(
      pickEventCard([genericCard], {
        gameId: 'g1',
        day: 5,
        relationship: rel,
        timeOfDay: 'night',
        flags: new Set(['met_at_bar']),
      })?.slug,
    ).toBe('rainy_evening_chat');
  });
});
