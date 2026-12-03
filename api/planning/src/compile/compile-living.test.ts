// api/planning/src/compile/compile-living.test.ts
import { describe, expect, test } from '@jest/globals';
import type { Ending, EventCard, Season } from '@las-flores/api-contracts';
import {
  InMemoryEndingRepository,
  InMemoryEventCardRepository,
  InMemorySeasonRepository,
} from '../canon/living-repository.js';
import { LIVING_ISSUE_CODES, type LivingContentLookup } from '../validate/validate-living.js';
import { COMPILE_LIVING_ISSUE_CODES, compileLiving } from './compile-living.js';

const lookup: LivingContentLookup = {
  characters: async (slugs) => new Set(slugs.filter((s) => s === 'hana')),
  scenes: async (slugs) => new Set(slugs.filter((s) => s.startsWith('hana_'))),
  flags: async (slugs) => new Set(slugs),
};

describe('compileLiving', () => {
  const cardA: EventCard = {
    slug: 'card_a',
    category: 'mundane_date',
    character: 'hana',
    gate: { timeOfDay: ['day'] },
    weight: 1,
    scene_slug: 'hana_date_a',
    cooldown_days: 2,
  };
  const cardB: EventCard = {
    slug: 'card_b',
    category: 'vulnerability',
    character: 'hana',
    gate: { timeOfDay: ['night'] },
    weight: 2,
    scene_slug: 'hana_vuln_b',
    cooldown_days: 4,
  };
  const ending: Ending = {
    id: 'hana_distant',
    character: 'hana',
    kind: 'distant',
    gate: { axes: { familiarity: { max: 10 } } },
    season: 'season_1',
  };
  const season: Season = { slug: 'season_1', length_days: 30 };

  test('produces deterministic sorted catalog and identical content_hash regardless of insertion order', async () => {
    const r1 = await compileLiving({
      cards: new InMemoryEventCardRepository([cardA, cardB]),
      endings: new InMemoryEndingRepository([ending]),
      seasons: new InMemorySeasonRepository([season]),
      lookup,
    });
    const r2 = await compileLiving({
      cards: new InMemoryEventCardRepository([cardB, cardA]),
      endings: new InMemoryEndingRepository([ending]),
      seasons: new InMemorySeasonRepository([season]),
      lookup,
    });
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r1.catalog?.cards.map((c) => c.slug)).toEqual(['card_a', 'card_b']);
    expect(r1.catalog?.content_hash).toBe(r2.catalog?.content_hash);
  });

  test('all-or-nothing: returns ok: false and no catalog on validation error', async () => {
    const res = await compileLiving({
      cards: new InMemoryEventCardRepository([{ ...cardA, scene_slug: 'missing_scene' }]),
      endings: new InMemoryEndingRepository([ending]),
      seasons: new InMemorySeasonRepository([season]),
      lookup,
    });
    expect(res.ok).toBe(false);
    expect(res.catalog).toBeUndefined();
    expect(res.issues.map((i) => i.code)).toEqual([LIVING_ISSUE_CODES.LIVING_CARD_SCENE_MISSING]);
  });

  test('catches duplicate repos, contract-invalid entities, and emits hint when lookup.flags is omitted', async () => {
    const dupRes = await compileLiving({
      cards: new InMemoryEventCardRepository([cardA, cardA]),
      endings: new InMemoryEndingRepository([ending]),
      seasons: new InMemorySeasonRepository([season]),
      lookup,
    });
    expect(dupRes.ok).toBe(false);
    expect(dupRes.issues.map((i) => i.code)).toContain(LIVING_ISSUE_CODES.LIVING_CARD_DUPLICATE_SLUG);

    const badContract = await compileLiving({
      cards: new InMemoryEventCardRepository([{ ...cardA, weight: 0 }]),
      endings: new InMemoryEndingRepository([ending]),
      seasons: new InMemorySeasonRepository([season]),
      lookup: { characters: lookup.characters, scenes: lookup.scenes },
    });
    expect(badContract.ok).toBe(false);
    expect(badContract.issues.map((i) => i.code)).toContain(COMPILE_LIVING_ISSUE_CODES.LIVING_CARD_CONTRACT_INVALID);
    expect(badContract.issues.map((i) => i.code)).toContain(COMPILE_LIVING_ISSUE_CODES.LIVING_FLAGS_UNVERIFIED);
  });
});
