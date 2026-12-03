// api/contracts/src/hangout/hangout-intent.ts
// #167 (backend): Clamped AI Hangout outcome intent contract.
// Client-side AI Hangout Mode may only submit a small familiarity delta (clamped ±2)
// and/or a daily_vibe label from a closed vocabulary. It may NEVER mutate status, posture,
// trust, alignment, tension, debt, visibility, flags, or endings, nor send free-text/PII.

import { isValidSlug } from '../scene/slug.js';
import type { ValidationIssue } from '../validation/issue.js';

export const HANGOUT_VIBES = ['calm', 'playful', 'tense', 'warm', 'distant'] as const;
export type HangoutVibe = (typeof HANGOUT_VIBES)[number];

export const HANGOUT_LIMITS = {
  familiarity: 2,
} as const;

export interface HangoutOutcomeIntent {
  character_id: string;
  familiarity_delta?: number;
  daily_vibe?: HangoutVibe;
}

export const HANGOUT_INTENT_JSON_KEYS = ['character_id', 'daily_vibe', 'familiarity_delta'] as const;

export const HANGOUT_INTENT_ISSUE_CODES = {
  HANGOUT_NOT_OBJECT: 'HANGOUT_NOT_OBJECT',
  HANGOUT_FIELD_UNKNOWN: 'HANGOUT_FIELD_UNKNOWN',
  HANGOUT_FIELD_MISSING: 'HANGOUT_FIELD_MISSING',
  HANGOUT_CHARACTER_INVALID: 'HANGOUT_CHARACTER_INVALID',
  HANGOUT_DELTA_INVALID: 'HANGOUT_DELTA_INVALID',
  HANGOUT_VIBE_INVALID: 'HANGOUT_VIBE_INVALID',
  HANGOUT_EMPTY_INTENT: 'HANGOUT_EMPTY_INTENT',
} as const;

export type HangoutIntentIssueCode = (typeof HANGOUT_INTENT_ISSUE_CODES)[keyof typeof HANGOUT_INTENT_ISSUE_CODES];
export type HangoutIntentIssue = ValidationIssue<HangoutIntentIssueCode>;

export type ParseHangoutIntentResult =
  | { ok: true; intent: HangoutOutcomeIntent }
  | { ok: false; issues: HangoutIntentIssue[] };

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Clamps familiarity delta to [-2, +2] and normalizes -0 to 0. */
export function clampHangoutFamiliarityDelta(delta: number): number {
  const clamped = Math.min(HANGOUT_LIMITS.familiarity, Math.max(-HANGOUT_LIMITS.familiarity, delta));
  return clamped === 0 ? 0 : clamped;
}

/**
 * Parses and validates an untrusted HangoutOutcomeIntent payload.
 * Rejects any unknown/forbidden keys (such as status, posture, trust, flags, or free-text fields).
 * Out-of-range finite integer `familiarity_delta` values are accepted here and clamped at apply time.
 */
export function parseHangoutIntent(input: unknown): ParseHangoutIntentResult {
  const issues: HangoutIntentIssue[] = [];
  const add = (code: HangoutIntentIssueCode, path: string, message: string) =>
    issues.push({ code, path, message, severity: 'error' });

  if (!isPlainObject(input)) {
    add('HANGOUT_NOT_OBJECT', '', 'hangout intent must be a plain object');
    return { ok: false, issues };
  }

  for (const key of Object.keys(input)) {
    if (!(HANGOUT_INTENT_JSON_KEYS as readonly string[]).includes(key)) {
      add('HANGOUT_FIELD_UNKNOWN', key, `unknown or forbidden field '${key}'`);
    }
  }

  if (input.character_id === undefined) {
    add('HANGOUT_FIELD_MISSING', 'character_id', `'character_id' is required`);
  } else if (!isValidSlug(input.character_id)) {
    add('HANGOUT_CHARACTER_INVALID', 'character_id', `'character_id' must be an identifier-valid slug`);
  }

  if (input.familiarity_delta !== undefined) {
    if (typeof input.familiarity_delta !== 'number' || !Number.isSafeInteger(input.familiarity_delta)) {
      add('HANGOUT_DELTA_INVALID', 'familiarity_delta', `'familiarity_delta' must be a safe integer`);
    }
  }

  if (input.daily_vibe !== undefined) {
    if (typeof input.daily_vibe !== 'string' || !(HANGOUT_VIBES as readonly string[]).includes(input.daily_vibe)) {
      add('HANGOUT_VIBE_INVALID', 'daily_vibe', `'daily_vibe' must be one of ${HANGOUT_VIBES.join(', ')}`);
    }
  }

  if (input.familiarity_delta === undefined && input.daily_vibe === undefined) {
    add('HANGOUT_EMPTY_INTENT', '', 'at least one of familiarity_delta or daily_vibe is required');
  }

  if (issues.length > 0) return { ok: false, issues };

  const intent: HangoutOutcomeIntent = {
    character_id: input.character_id as string,
  };
  if (input.familiarity_delta !== undefined) {
    const d = input.familiarity_delta as number;
    intent.familiarity_delta = d === 0 ? 0 : d;
  }
  if (input.daily_vibe !== undefined) {
    intent.daily_vibe = input.daily_vibe as HangoutVibe;
  }
  return { ok: true, intent };
}
