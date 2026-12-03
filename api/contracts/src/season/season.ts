// api/contracts/src/season/season.ts
// #166: Finite Season window contract (e.g., 30 days per N&M LTD study window).

import { isValidSlug } from '../scene/slug.js';
import { createValidationResult, type ValidationIssue, type ValidationResult } from '../validation/issue.js';

export const SEASON_SCHEMA_VERSION = 1 as const;
export const DEFAULT_SEASON_LENGTH_DAYS = 30 as const;

export interface Season {
  slug: string;
  length_days: number;
}

export const SEASON_JSON_KEYS = ['length_days', 'schema_version', 'slug'] as const;

export const SEASON_ISSUE_CODES = {
  SEASON_NOT_OBJECT: 'SEASON_NOT_OBJECT',
  SEASON_FIELD_UNKNOWN: 'SEASON_FIELD_UNKNOWN',
  SEASON_FIELD_MISSING: 'SEASON_FIELD_MISSING',
  SEASON_SCHEMA_VERSION_MISMATCH: 'SEASON_SCHEMA_VERSION_MISMATCH',
  SEASON_SLUG_INVALID: 'SEASON_SLUG_INVALID',
  SEASON_LENGTH_INVALID: 'SEASON_LENGTH_INVALID',
} as const;

export type SeasonIssueCode = (typeof SEASON_ISSUE_CODES)[keyof typeof SEASON_ISSUE_CODES];
export type SeasonIssue = ValidationIssue<SeasonIssueCode>;
export type SeasonValidationResult = ValidationResult<SeasonIssueCode>;

export class InvalidSeasonError extends Error {
  constructor(readonly issues: SeasonIssue[]) {
    super(`invalid season: ${issues.map((i) => `${i.path || '<root>'}: ${i.message}`).join('; ')}`);
    this.name = 'InvalidSeasonError';
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function validateSeason(input: unknown): SeasonValidationResult {
  const issues: SeasonIssue[] = [];
  const add = (code: SeasonIssueCode, path: string, message: string) =>
    issues.push({ code, path, message, severity: 'error' });

  if (!isPlainObject(input)) {
    add('SEASON_NOT_OBJECT', '', 'season must be a plain object');
    return createValidationResult(issues);
  }
  for (const key of Object.keys(input)) {
    if (!(SEASON_JSON_KEYS as readonly string[]).includes(key)) {
      add('SEASON_FIELD_UNKNOWN', key, `unknown field '${key}'`);
    }
  }
  for (const key of SEASON_JSON_KEYS) {
    if (input[key] === undefined) {
      add('SEASON_FIELD_MISSING', key, `'${key}' is required`);
    }
  }
  if (input.schema_version !== undefined && input.schema_version !== SEASON_SCHEMA_VERSION) {
    add('SEASON_SCHEMA_VERSION_MISMATCH', 'schema_version', `'schema_version' must be ${SEASON_SCHEMA_VERSION}`);
  }
  if (input.slug !== undefined && !isValidSlug(input.slug)) {
    add('SEASON_SLUG_INVALID', 'slug', `'slug' must be an identifier-valid slug`);
  }
  if (
    input.length_days !== undefined &&
    (typeof input.length_days !== 'number' || !Number.isSafeInteger(input.length_days) || input.length_days < 1)
  ) {
    add('SEASON_LENGTH_INVALID', 'length_days', `'length_days' must be an integer >= 1`);
  }

  return createValidationResult(issues);
}

export function seasonFromJSON(input: unknown): Season {
  const res = validateSeason(input);
  if (!res.valid) throw new InvalidSeasonError(res.issues);
  const raw = input as Record<string, unknown>;
  return { slug: raw.slug as string, length_days: raw.length_days as number };
}

export function seasonToJSON(season: Season): Record<string, unknown> {
  return {
    length_days: season.length_days,
    schema_version: SEASON_SCHEMA_VERSION,
    slug: season.slug,
  };
}
