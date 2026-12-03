// api/contracts/src/event-card/event-card.test.ts
import { describe, expect, test } from '@jest/globals';
import {
  EVENT_CARD_ISSUE_CODES,
  EVENT_CARD_SCHEMA_VERSION,
  InvalidEventCardError,
  eventCardFromJSON,
  eventCardToJSON,
  validateEventCard,
} from './event-card.js';

describe('event-card', () => {
  const validRaw = {
    schema_version: EVENT_CARD_SCHEMA_VERSION,
    slug: 'late_night_friction',
    category: 'conflict',
    character: 'hana',
    gate: { posture: ['guarded'], axes: { tension: { min: 20 } } },
    weight: 3,
    scene_slug: 'hana_conflict_01',
    cooldown_days: 5,
  };

  test('validates and round-trips a valid EventCard', () => {
    expect(validateEventCard(validRaw)).toEqual({ valid: true, issues: [] });
    const card = eventCardFromJSON(validRaw);
    expect(card.character).toBe('hana');
    expect(eventCardToJSON(card)).toEqual(validRaw);
  });

  test('rejects bad weight, cooldown, category, and missing fields', () => {
    const res = validateEventCard({
      schema_version: 2,
      slug: '1bad',
      category: 'party',
      gate: {},
      weight: 0,
      cooldown_days: -1,
    });
    expect(res.valid).toBe(false);
    const codes = res.issues.map((i) => i.code);
    expect(codes).toContain(EVENT_CARD_ISSUE_CODES.CARD_FIELD_MISSING);
    expect(codes).toContain(EVENT_CARD_ISSUE_CODES.CARD_SCHEMA_VERSION_MISMATCH);
    expect(codes).toContain(EVENT_CARD_ISSUE_CODES.CARD_SLUG_INVALID);
    expect(codes).toContain(EVENT_CARD_ISSUE_CODES.CARD_CATEGORY_INVALID);
    expect(codes).toContain(EVENT_CARD_ISSUE_CODES.CARD_WEIGHT_INVALID);
    expect(codes).toContain(EVENT_CARD_ISSUE_CODES.CARD_COOLDOWN_INVALID);
    expect(() => eventCardFromJSON({})).toThrow(InvalidEventCardError);
  });
});
