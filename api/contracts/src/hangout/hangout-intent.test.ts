// api/contracts/src/hangout/hangout-intent.test.ts
import { describe, expect, test } from '@jest/globals';
import {
  HANGOUT_INTENT_ISSUE_CODES,
  clampHangoutFamiliarityDelta,
  parseHangoutIntent,
} from './hangout-intent.js';

describe('hangout-intent', () => {
  test('accepts valid familiarity_delta and daily_vibe and normalizes -0', () => {
    const res = parseHangoutIntent({
      character_id: 'hana',
      familiarity_delta: -0,
      daily_vibe: 'warm',
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(Object.is(res.intent.familiarity_delta, 0)).toBe(true);
      expect(res.intent.daily_vibe).toBe('warm');
    }
  });

  test('rejects forbidden keys (status, posture, trust, prompt) and invalid types', () => {
    const forbidden = parseHangoutIntent({
      character_id: 'hana',
      familiarity_delta: 1,
      status: 'lover',
      posture: 'open',
      trust: 10,
      prompt: 'secret',
    });
    expect(forbidden.ok).toBe(false);
    if (!forbidden.ok) {
      expect(forbidden.issues.filter((i) => i.code === HANGOUT_INTENT_ISSUE_CODES.HANGOUT_FIELD_UNKNOWN)).toHaveLength(4);
    }

    const nonObj = parseHangoutIntent(null);
    expect(nonObj.ok).toBe(false);
    if (!nonObj.ok) expect(nonObj.issues.map((i) => i.code)).toContain(HANGOUT_INTENT_ISSUE_CODES.HANGOUT_NOT_OBJECT);

    const badChar = parseHangoutIntent({ character_id: '', familiarity_delta: 1 });
    expect(badChar.ok).toBe(false);
    if (!badChar.ok) expect(badChar.issues.map((i) => i.code)).toContain(HANGOUT_INTENT_ISSUE_CODES.HANGOUT_CHARACTER_INVALID);

    expect(parseHangoutIntent({ character_id: 'hana', familiarity_delta: 1.5 }).ok).toBe(false);
    expect(parseHangoutIntent({ character_id: 'hana', familiarity_delta: Number.NaN }).ok).toBe(false);
    expect(parseHangoutIntent({ character_id: 'hana', daily_vibe: 'ecstatic' }).ok).toBe(false);
    expect(parseHangoutIntent({ character_id: 'hana' }).ok).toBe(false);
  });

  test('clampHangoutFamiliarityDelta clamps to [-2, +2]', () => {
    expect(clampHangoutFamiliarityDelta(2147483647)).toBe(2);
    expect(clampHangoutFamiliarityDelta(-999)).toBe(-2);
    expect(clampHangoutFamiliarityDelta(2)).toBe(2);
    expect(clampHangoutFamiliarityDelta(-2)).toBe(-2);
    expect(Object.is(clampHangoutFamiliarityDelta(-0), 0)).toBe(true);
  });
});
