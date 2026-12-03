// api/planning/src/validate/validate-living.test.ts
import { describe, expect, test } from '@jest/globals';
import { and, flag, not, type Ending, type EventCard, type Season } from '@las-flores/api-contracts';
import { LIVING_ISSUE_CODES, validateLivingContent, type LivingContentLookup } from './validate-living.js';

const makeLookup = (chars: string[], scenes: string[]): LivingContentLookup => ({
  characters: async (slugs) => new Set(slugs.filter((s) => chars.includes(s))),
  scenes: async (slugs) => new Set(slugs.filter((s) => scenes.includes(s))),
});

describe('validateLivingContent', () => {
  const season: Season = { slug: 'season_1', length_days: 30 };
  const conflictCard: EventCard = {
    slug: 'hana_fight',
    category: 'conflict',
    character: 'hana',
    gate: { posture: ['guarded'] },
    weight: 2,
    scene_slug: 'hana_fight_scene',
    cooldown_days: 3,
  };
  const reconcileCard: EventCard = {
    slug: 'hana_makeup',
    category: 'reconciliation',
    character: 'hana',
    gate: { posture: ['open'] },
    weight: 1,
    scene_slug: 'hana_makeup_scene',
    cooldown_days: 3,
  };
  const ending: Ending = {
    id: 'hana_friend',
    character: 'hana',
    kind: 'friend',
    gate: { axes: { trust: { min: 40 } } },
    season: 'season_1',
  };

  test('passes valid cards, endings, and seasons with no issues', async () => {
    const res = await validateLivingContent(
      { cards: [conflictCard, reconcileCard], endings: [ending], seasons: [season] },
      makeLookup(['hana'], ['hana_fight_scene', 'hana_makeup_scene']),
    );
    expect(res).toEqual({ valid: true, issues: [] });
  });

  test('warns when conflict cards have no reconciliation card for character', async () => {
    const res = await validateLivingContent(
      { cards: [conflictCard], endings: [], seasons: [season] },
      makeLookup(['hana'], ['hana_fight_scene']),
    );
    expect(res.valid).toBe(true);
    expect(res.issues).toHaveLength(1);
    expect(res.issues[0]?.code).toBe(LIVING_ISSUE_CODES.LIVING_CARD_NO_RECONCILIATION);
    expect(res.issues[0]?.severity).toBe('warning');
  });

  test('reports missing characters, scenes, seasons, duplicates, and unsatisfiable gates', async () => {
    const badCard: EventCard = {
      ...conflictCard,
      character: 'ghost',
      scene_slug: 'missing_scene',
      gate: { when: and([flag('a', true), not(flag('a', true))]) },
    };
    const badEnding: Ending = {
      ...ending,
      character: 'ghost',
      season: 'season_99',
      gate: { axes: { trust: { min: 50, max: 10 } } },
    };
    const res = await validateLivingContent(
      {
        cards: [badCard, badCard],
        endings: [badEnding, badEnding],
        seasons: [season, season],
      },
      makeLookup([], []),
    );
    expect(res.valid).toBe(false);
    const codes = res.issues.map((i) => i.code);
    expect(codes).toContain(LIVING_ISSUE_CODES.LIVING_SEASON_DUPLICATE_SLUG);
    expect(codes).toContain(LIVING_ISSUE_CODES.LIVING_CARD_DUPLICATE_SLUG);
    expect(codes).toContain(LIVING_ISSUE_CODES.LIVING_CARD_CHARACTER_MISSING);
    expect(codes).toContain(LIVING_ISSUE_CODES.LIVING_CARD_SCENE_MISSING);
    expect(codes).toContain(LIVING_ISSUE_CODES.LIVING_CARD_GATE_UNSATISFIABLE);
    expect(codes).toContain(LIVING_ISSUE_CODES.LIVING_ENDING_DUPLICATE_ID);
    expect(codes).toContain(LIVING_ISSUE_CODES.LIVING_ENDING_CHARACTER_MISSING);
    expect(codes).toContain(LIVING_ISSUE_CODES.LIVING_ENDING_SEASON_MISSING);
    expect(codes).toContain(LIVING_ISSUE_CODES.LIVING_ENDING_GATE_UNSATISFIABLE);
  });

  test('catches out-of-range axis bounds, missing flags, and 16-vs-17 flag var boundary', async () => {
    const outOfRangeCard: EventCard = {
      ...reconcileCard,
      slug: 'unreachable_axis',
      gate: { axes: { familiarity: { min: 150 } }, when: flag('missing_flag', true) },
    };
    const exact16Flags = Array.from({ length: 16 }, (_, i) => flag(`f_${i}`, true));
    const decidableEnding: Ending = {
      ...ending,
      id: 'decidable_16',
      gate: { when: and(exact16Flags) },
    };
    const many17Flags = Array.from({ length: 17 }, (_, i) => flag(`f_${i}`, true));
    const undecidableEnding: Ending = {
      ...ending,
      id: 'complex_ending',
      gate: { when: and(many17Flags) },
    };
    const missingFlagEnding: Ending = {
      ...ending,
      id: 'bad_flag_ending',
      gate: { when: flag('unknown_ending_flag', true) },
    };
    const lookupWithFlags: LivingContentLookup = {
      characters: async (slugs) => new Set(slugs.filter((s) => s === 'hana')),
      scenes: async (slugs) => new Set(slugs.filter((s) => s === 'hana_makeup_scene')),
      flags: async (slugs) => new Set(slugs.filter((s) => s.startsWith('f_'))),
    };
    const ok16 = await validateLivingContent(
      { cards: [], endings: [decidableEnding], seasons: [season] },
      lookupWithFlags,
    );
    expect(ok16.issues.map((i) => i.code)).not.toContain(LIVING_ISSUE_CODES.LIVING_ENDING_GATE_UNDECIDABLE);

    const res = await validateLivingContent(
      { cards: [outOfRangeCard], endings: [undecidableEnding, missingFlagEnding], seasons: [season] },
      lookupWithFlags,
    );
    expect(res.valid).toBe(false);
    expect(res.issues.map((i) => i.code)).toContain(LIVING_ISSUE_CODES.LIVING_CARD_GATE_UNSATISFIABLE);
    expect(res.issues.map((i) => i.code)).toContain(LIVING_ISSUE_CODES.LIVING_CARD_FLAG_MISSING);
    expect(res.issues.map((i) => i.code)).toContain(LIVING_ISSUE_CODES.LIVING_ENDING_FLAG_MISSING);
    const hint = res.issues.find((i) => i.code === LIVING_ISSUE_CODES.LIVING_ENDING_GATE_UNDECIDABLE);
    expect(hint?.severity).toBe('hint');
  });
});
