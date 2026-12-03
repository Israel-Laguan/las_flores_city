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

  test('validates and round-trips a non-romantic Ending', () => {
    expect(validateEnding(validRaw)).toEqual({ valid: true, issues: [] });
    const ending = endingFromJSON(validRaw);
    expect(endingToJSON(ending)).toEqual(validRaw);
  });

  test('rejects invalid kind and missing fields', () => {
    const res = validateEnding({ schema_version: 1, id: 'bad-id', kind: 'secret' });
    expect(res.valid).toBe(false);
    const codes = res.issues.map((i) => i.code);
    expect(codes).toContain(ENDING_ISSUE_CODES.ENDING_FIELD_MISSING);
    expect(codes).toContain(ENDING_ISSUE_CODES.ENDING_ID_INVALID);
    expect(codes).toContain(ENDING_ISSUE_CODES.ENDING_KIND_INVALID);
    expect(() => endingFromJSON(null)).toThrow(InvalidEndingError);
  });
});
