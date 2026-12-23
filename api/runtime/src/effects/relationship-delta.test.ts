import { describe, expect, test } from '@jest/globals';
import type { ContentTier } from '@las-flores/api-contracts';
import { inMemoryWorld } from './in-memory.js';
import type { Relationship } from './ports.js';
import { applyRelationshipDeltas, relationshipSnapshot } from './relationship-delta.js';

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
      { tierOf: (s) => tiers[s] },
    );
    expect(res).toEqual({ applied: ['camila'], dropped: ['bob', 'ghost', 'thug'] });
    const byId = new Map((await relationships.listForGame('g')).map((r) => [r.characterId, r]));
    expect(byId.get('camila')).toMatchObject({ trust: 100, tension: 0 });
    expect(byId.get('bob')?.trust).toBe(10);
    expect(byId.has('ghost')).toBe(false);
  });

  test('the first effect on a named character creates the relationship', async () => {
    const { relationships } = inMemoryWorld();
    const res = await applyRelationshipDeltas(relationships, 'g', { camila: { trust: 1 } }, { tierOf: (s) => tiers[s] });
    expect(res).toEqual({ applied: ['camila'], dropped: [] });
    expect(await relationships.listForGame('g')).toMatchObject([{ characterId: 'camila', trust: 1, status: 'STRANGER' }]);
  });

  test('meters accumulate and clamp; status, flags and memory overwrite; other flags survive', async () => {
    const { relationships } = inMemoryWorld();
    await relationships.put(rel('layla', { flags: { hangout: { day: 1 }, meters: { romance: 98, vibe: -5 } } }));
    await applyRelationshipDeltas(relationships, 'g', { layla: { romance: 5, bond: 2 } }, {
      set: { layla: { status: 'ROMANTIC', flags: { girlfriend: true }, memory: { lounge: 1 } } }, day: 7,
    });
    const [row] = await relationships.listForGame('g');
    expect(row).toMatchObject({ status: 'ROMANTIC', lastEncounterDay: 7 });
    expect(row.flags).toEqual({ hangout: { day: 1 }, meters: { romance: 100, vibe: -5, bond: 2 }, girlfriend: true, memory: { lounge: 1 } });
    expect(relationshipSnapshot(row)).toMatchObject({ posture: 'WARM', meters: { romance: 100 } });
  });

  test('no delta is a no-op', async () => {
    const { relationships } = inMemoryWorld();
    expect(await applyRelationshipDeltas(relationships, 'g', undefined)).toEqual({ applied: [], dropped: [] });
  });
});

describe('applyRelationshipDeltas robustness', () => {
  test('rounds fractional sums to integers (SMALLINT axes)', async () => {
    const { relationships } = inMemoryWorld();
    await relationships.put(rel('camila'));
    await applyRelationshipDeltas(relationships, 'g', { camila: { trust: 2.5 } }, { tierOf: (s) => tiers[s] });
    expect((await relationships.listForGame('g'))[0].trust).toBe(13);
  });

  test('only named characters are put', async () => {
    const { relationships } = inMemoryWorld();
    await relationships.put(rel('camila'));
    const puts: string[] = [];
    const spy = { listForGame: (g: string) => relationships.listForGame(g), put: async (r: Relationship) => void puts.push(r.characterId) };
    await applyRelationshipDeltas(spy, 'g', { camila: { trust: 1 }, nobody: { trust: 1 } }, { tierOf: (s) => (s === 'camila' ? 'named' : undefined) });
    expect(puts).toEqual(['camila']);
  });
});

describe('applyRelationshipDeltas ordering', () => {
  test('all rows are computed before any put: a throwing tier lookup on a later row writes nothing', async () => {
    const { relationships } = inMemoryWorld();
    await relationships.put(rel('camila'));
    await relationships.put(rel('lucia'));
    const puts: string[] = [];
    const spy = { listForGame: (g: string) => relationships.listForGame(g), put: async (r: Relationship) => void puts.push(r.characterId) };
    const tierOf = (s: string): ContentTier => {
      if (s === 'lucia') throw new Error('boom');
      return 'named';
    };
    await expect(applyRelationshipDeltas(spy, 'g', { camila: { trust: 1 }, lucia: { trust: 1 } }, { tierOf })).rejects.toThrow('boom');
    expect(puts).toEqual([]);
  });
});
