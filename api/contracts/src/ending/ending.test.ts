// api/contracts/src/ending/ending.test.ts
import { describe, expect, test } from '@jest/globals';
import {
  ENDING_ISSUE_CODES,
  ENDING_SCHEMA_VERSION,
  InvalidEndingError,
  endingFromJSON,
  endingToJSON,
  validateEnding,
} from './ending.js';

describe('ending', () => {
  const validRaw = {
    schema_version: ENDING_SCHEMA_VERSION,
    id: 'hana_beyond_repair',
    character: 'hana',
    kind: 'beyond_repair',
    gate: { axes: { trust: { max: -40 }, tension: { min: 70 } } },
    season: 'season_1',
  };

  test('validates and round-trips a non-romantic Ending with and without season', () => {
    expect(validateEnding(validRaw)).toEqual({ valid: true, issues: [] });
    const ending = endingFromJSON(validRaw);
    expect(endingToJSON(ending)).toEqual(validRaw);

    const { season: _season, ...noSeason } = validRaw;
    expect(validateEnding(noSeason)).toEqual({ valid: true, issues: [] });
    expect(endingToJSON(endingFromJSON(noSeason))).toEqual(noSeason);
  });

  test('rejects invalid fields across all ending issue codes', () => {
    const res = validateEnding({
      schema_version: 2,
      id: 'bad-id',
      character: 'bad-char',
      season: 'bad-season',
      kind: 'secret',
      gate: { timeOfDay: ['midnight'] },
      extra: 1,
    });
    expect(res.valid).toBe(false);
    const codes = res.issues.map((i) => i.code);
    expect(codes).toContain(ENDING_ISSUE_CODES.ENDING_FIELD_UNKNOWN);
    expect(codes).toContain(ENDING_ISSUE_CODES.ENDING_SCHEMA_VERSION_MISMATCH);
    expect(codes).toContain(ENDING_ISSUE_CODES.ENDING_ID_INVALID);
    expect(codes).toContain(ENDING_ISSUE_CODES.ENDING_CHARACTER_INVALID);
    expect(codes).toContain(ENDING_ISSUE_CODES.ENDING_SEASON_INVALID);
    expect(codes).toContain(ENDING_ISSUE_CODES.ENDING_KIND_INVALID);
    expect(codes).toContain(ENDING_ISSUE_CODES.ENDING_GATE_INVALID);
    expect(validateEnding({}).issues.map((i) => i.code)).toContain(ENDING_ISSUE_CODES.ENDING_FIELD_MISSING);
    expect(() => endingFromJSON(null)).toThrow(InvalidEndingError);
  });
});
