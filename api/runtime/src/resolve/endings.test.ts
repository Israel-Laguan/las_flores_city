// api/runtime/src/resolve/endings.test.ts
import { describe, expect, test } from '@jest/globals';
import type { Ending, Season } from '@las-flores/api-contracts';
import type { Relationship } from '../effects/ports.js';
import { InMemoryDiscoveredEndingRepository } from '../state/in-memory.js';
import { discoverEndings, evaluateEndings } from './endings.js';
import { InMemoryLivingContentSource } from './living-source.js';
import { createEndingsHandler } from '../serve/endings.js';

const rel: Relationship = {
  gameId: 'g1',
  characterId: 'hana',
  trust: -50,
  familiarity: 40,
  alignment: -20,
  tension: 80,
  debt: 0,
  visibility: 30,
  status: 'estranged',
  posture: 'hostile',
  dailyVibe: 'tense',
  memory: [],
  flags: {},
  lastEncounterDay: 29,
  lastDecayDay: null,
};

const season: Season = { slug: 'season_1', length_days: 30 };

const endings: Ending[] = [
  {
    id: 'hana_beyond_repair',
    character: 'hana',
    kind: 'beyond_repair',
    gate: { axes: { trust: { max: -40 }, tension: { min: 70 } } },
    season: 'season_1',
  },
  {
    id: 'hana_friend',
    character: 'hana',
    kind: 'friend',
    gate: { axes: { trust: { min: 40 } } },
    season: 'season_1',
  },
];

describe('endings & discovered_endings', () => {
  test('gates on season length_days and relationship axes', () => {
    expect(evaluateEndings(endings, rel, new Set(), 29, season)).toEqual([]);
    const unlocked = evaluateEndings(endings, rel, new Set(), 30, season);
    expect(unlocked.map((e) => e.id)).toEqual(['hana_beyond_repair']);
  });

  test('reads relationship meters where they are stored (flags.meters)', () => {
    const gated: Ending[] = [
      { ...endings[1], id: 'cold', gate: { meters: { romance: { max: 0 } } }, season: undefined },
      { ...endings[1], id: 'lovers', gate: { meters: { romance: { min: 5 } } }, season: undefined },
    ];
    const close = { ...rel, flags: { meters: { romance: 5 } } };
    expect(evaluateEndings(gated, close, new Set(), 30).map((e) => e.id)).toEqual(['lovers']);
    expect(evaluateEndings(gated, rel, new Set(), 30).map((e) => e.id)).toEqual(['cold']);
  });

  test('discoverEndings is idempotent and persists across replays for the player', async () => {
    const repo = new InMemoryDiscoveredEndingRepository();
    const first = await discoverEndings(
      { endings: repo },
      { playerId: 'p1', endings, relationship: rel, flags: new Set(), day: 30, season },
    );
    expect(first.map((e) => e.id)).toEqual(['hana_beyond_repair']);

    const second = await discoverEndings(
      { endings: repo },
      { playerId: 'p1', endings, relationship: rel, flags: new Set(), day: 30, season },
    );
    expect(second).toEqual([]);

    const codex = await repo.list('p1');
    expect(codex).toHaveLength(1);
    expect(codex[0]).toMatchObject({ playerId: 'p1', characterId: 'hana', endingId: 'hana_beyond_repair' });
    expect(await repo.list('p2')).toEqual([]);

    const handler = createEndingsHandler({ endings: repo });
    const res = await handler({ playerId: 'p1' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, data: { endings: codex } });
    const otherRes = await handler({ playerId: 'p2' });
    expect(otherRes.body).toMatchObject({ success: true, data: { endings: [] } });
  });

  test('does not unlock season-bound endings when season is omitted, and InMemory repositories enforce invariants', async () => {
    expect(evaluateEndings(endings, rel, new Set(), 30)).toEqual([]);

    const repo = new InMemoryDiscoveredEndingRepository();
    await expect(repo.unlock('p1', '', 'e1')).rejects.toThrow(/non-empty/);
    await expect(repo.unlock('p1', 'hana', '')).rejects.toThrow(/non-empty/);

    expect(() => new InMemoryLivingContentSource({ seasons: [season, season] })).toThrow(/duplicate season slug/);
    const source = new InMemoryLivingContentSource({ seasons: [season], endings });
    const s1 = await source.getSeason('season_1');
    s1!.length_days = 999;
    expect((await source.getSeason('season_1'))?.length_days).toBe(30);
  });

  test('honors timeOfDay when an ending gates on it', () => {
    const nightEnding: Ending = {
      id: 'hana_midnight',
      character: 'hana',
      kind: 'distant',
      gate: { timeOfDay: ['night'] },
      season: 'season_1',
    };
    expect(evaluateEndings([nightEnding], rel, new Set(), 30, season, 'day')).toEqual([]);
    expect(evaluateEndings([nightEnding], rel, new Set(), 30, season, 'night').map((e) => e.id)).toEqual(['hana_midnight']);
  });
});
