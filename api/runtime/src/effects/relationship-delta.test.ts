import { describe, expect, test } from '@jest/globals';
import type { ContentTier } from '@las-flores/api-contracts';
import { inMemoryWorld } from './in-memory.js';
import type { Relationship } from './ports.js';
import { applyRelationshipDeltas } from './relationship-delta.js';

const rel = (characterId: string, o: Partial<Relationship> = {}): Relationship => ({
  gameId: 'g', characterId, trust: 10, familiarity: 5, alignment: 0, tension: 0, debt: 0, visibility: 0, status: 'KNOWN',
  posture: null, dailyVibe: null, memory: [], flags: {}, lastEncounterDay: 1, lastDecayDay: null, ...o,
});
const tiers: Record<string, ContentTier> = { camila: 'named', bob: 'cameo', thug: 'mob' };

describe('applyRelationshipDeltas (SC-811)', () => {
  test('applies to named, clamps to axis range, drops cameo/mob/unknown without storing', async () => {
    const { relationships } = inMemoryWorld();
    for (const id of ['camila', 'bob', 'thug']) await relationships.put(rel(id, id === 'camila' ? { trust: 95 } : {}));
    const res = await applyRelationshipDeltas(
      relationships, 'g',
      { camila: { trust: 20, tension: -5 }, bob: { trust: 5 }, thug: { trust: 5 }, ghost: { trust: 5 } },
      (s) => tiers[s],
    );
    expect(res).toEqual({ applied: ['camila'], dropped: ['bob', 'ghost', 'thug'] });
    const byId = new Map((await relationships.listForGame('g')).map((r) => [r.characterId, r]));
    expect(byId.get('camila')).toMatchObject({ trust: 100, tension: 0 });
    expect(byId.get('bob')?.trust).toBe(10);
    expect(byId.has('ghost')).toBe(false);
  });

  test('named character without a relationship row is dropped (never created)', async () => {
    const { relationships } = inMemoryWorld();
    const res = await applyRelationshipDeltas(relationships, 'g', { camila: { trust: 1 } }, (s) => tiers[s]);
    expect(res).toEqual({ applied: [], dropped: ['camila'] });
    expect(await relationships.listForGame('g')).toEqual([]);
  });

  test('no delta is a no-op', async () => {
    const { relationships } = inMemoryWorld();
    expect(await applyRelationshipDeltas(relationships, 'g', undefined, () => undefined)).toEqual({ applied: [], dropped: [] });
  });
});
