// api/contracts/src/season/season.test.ts
import { describe, expect, test } from '@jest/globals';
import {
  DEFAULT_SEASON_LENGTH_DAYS,
  InvalidSeasonError,
  SEASON_ISSUE_CODES,
  SEASON_SCHEMA_VERSION,
  seasonFromJSON,
  seasonToJSON,
  validateSeason,
} from './season.js';

describe('season', () => {
  test('validates and round-trips a Season', () => {
    const raw = { schema_version: SEASON_SCHEMA_VERSION, slug: 'season_1', length_days: DEFAULT_SEASON_LENGTH_DAYS };
    expect(validateSeason(raw)).toEqual({ valid: true, issues: [] });
    expect(seasonToJSON(seasonFromJSON(raw))).toEqual(raw);
  });

  test('rejects non-object, missing fields, wrong schema_version, invalid slug, non-positive length_days, and unknown fields', () => {
    expect(validateSeason(null).issues.map((i) => i.code)).toEqual([SEASON_ISSUE_CODES.SEASON_NOT_OBJECT]);
    const missing = validateSeason({});
    expect(missing.issues.map((i) => i.code)).toContain(SEASON_ISSUE_CODES.SEASON_FIELD_MISSING);

    const res = validateSeason({ schema_version: 2, slug: 'bad-slug', length_days: 0, extra: true });
    expect(res.valid).toBe(false);
    const codes = res.issues.map((i) => i.code);
    expect(codes).toContain(SEASON_ISSUE_CODES.SEASON_SCHEMA_VERSION_MISMATCH);
    expect(codes).toContain(SEASON_ISSUE_CODES.SEASON_SLUG_INVALID);
    expect(codes).toContain(SEASON_ISSUE_CODES.SEASON_LENGTH_INVALID);
    expect(codes).toContain(SEASON_ISSUE_CODES.SEASON_FIELD_UNKNOWN);
    expect(() => seasonFromJSON({ schema_version: 1, slug: 's', length_days: -5 })).toThrow(InvalidSeasonError);
  });
});
