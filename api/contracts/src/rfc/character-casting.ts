// api/contracts/src/rfc/character-casting.ts
// #172 RFC (System B — Story Template + Character Casting):
// Role-slot definitions, eligibility gates (reusing RelationshipGate), and
// versioned, idempotent cast assignments.

import {
  checkRelationshipGate,
  type RelationshipGate,
} from '../gate/relationship-gate.js';
import { isValidSlug } from '../scene/slug.js';
import { createValidationResult, type ValidationIssue, type ValidationResult } from '../validation/issue.js';

export const CHARACTER_TIERS = ['named', 'generic'] as const;
export type CharacterTier = (typeof CHARACTER_TIERS)[number];

export interface StoryTemplateSlot {
  slot_id: string;
  role_tag: string;
  tier: CharacterTier;
  eligibility?: RelationshipGate;
  fixed_character?: string;
}

export interface CastAssignment {
  player_id: string;
  mission_id: string;
  slot_id: string;
  character_id: string;
  template_version: number;
  cast_at: string;
}

export const CASTING_ISSUE_CODES = {
  CAST_NOT_OBJECT: 'CAST_NOT_OBJECT',
  CAST_FIELD_UNKNOWN: 'CAST_FIELD_UNKNOWN',
  CAST_FIELD_MISSING: 'CAST_FIELD_MISSING',
  CAST_SLUG_INVALID: 'CAST_SLUG_INVALID',
  CAST_TIER_INVALID: 'CAST_TIER_INVALID',
  CAST_GATE_INVALID: 'CAST_GATE_INVALID',
  CAST_VERSION_INVALID: 'CAST_VERSION_INVALID',
  CAST_TIMESTAMP_INVALID: 'CAST_TIMESTAMP_INVALID',
} as const;

const SLOT_ALLOWED_KEYS = new Set(['slot_id', 'role_tag', 'tier', 'eligibility', 'fixed_character']);
const ASSIGNMENT_ALLOWED_KEYS = new Set([
  'player_id',
  'mission_id',
  'slot_id',
  'character_id',
  'template_version',
  'cast_at',
]);
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export type CastingIssueCode = (typeof CASTING_ISSUE_CODES)[keyof typeof CASTING_ISSUE_CODES];
export type CastingIssue = ValidationIssue<CastingIssueCode>;
export type CastingValidationResult = ValidationResult<CastingIssueCode>;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Deterministic, injective per-player/mission/slot idempotency key for atomic first-fetch casting. */
export function castIdempotencyKey(playerId: string, missionId: string, slotId: string): string {
  return [playerId, missionId, slotId].map((s) => encodeURIComponent(s.trim())).join(':');
}

/** Returns true when a saved cast assignment was created against an older template version. */
export function isCastStale(assignment: Pick<CastAssignment, 'template_version'>, currentTemplateVersion: number): boolean {
  return assignment.template_version !== currentTemplateVersion;
}

export function validateStoryTemplateSlot(input: unknown): CastingValidationResult {
  const issues: CastingIssue[] = [];
  const add = (code: CastingIssueCode, path: string, message: string) =>
    issues.push({ code, path, message, severity: 'error' });

  if (!isPlainObject(input)) {
    add('CAST_NOT_OBJECT', '', 'story template slot must be a plain object');
    return createValidationResult(issues);
  }

  for (const key of Object.keys(input)) {
    if (!SLOT_ALLOWED_KEYS.has(key)) {
      add('CAST_FIELD_UNKNOWN', key, `unknown field '${key}'`);
    }
  }

  for (const field of ['slot_id', 'role_tag'] as const) {
    if (input[field] === undefined) {
      add('CAST_FIELD_MISSING', field, `'${field}' is required`);
    } else if (!isValidSlug(input[field])) {
      add('CAST_SLUG_INVALID', field, `'${field}' must be a valid slug`);
    }
  }

  if (input.tier === undefined) {
    add('CAST_FIELD_MISSING', 'tier', `'tier' is required`);
  } else if (typeof input.tier !== 'string' || !(CHARACTER_TIERS as readonly string[]).includes(input.tier)) {
    add('CAST_TIER_INVALID', 'tier', `'tier' must be 'named' or 'generic'`);
  }

  if (input.fixed_character !== undefined && !isValidSlug(input.fixed_character)) {
    add('CAST_SLUG_INVALID', 'fixed_character', `'fixed_character' must be a valid slug`);
  }

  if (input.eligibility !== undefined) {
    for (const gi of checkRelationshipGate(input.eligibility, 'eligibility')) {
      add('CAST_GATE_INVALID', gi.path, `${gi.code}: ${gi.message}`);
    }
  }

  return createValidationResult(issues);
}

export function validateCastAssignment(input: unknown): CastingValidationResult {
  const issues: CastingIssue[] = [];
  const add = (code: CastingIssueCode, path: string, message: string) =>
    issues.push({ code, path, message, severity: 'error' });

  if (!isPlainObject(input)) {
    add('CAST_NOT_OBJECT', '', 'cast assignment must be a plain object');
    return createValidationResult(issues);
  }

  for (const key of Object.keys(input)) {
    if (!ASSIGNMENT_ALLOWED_KEYS.has(key)) {
      add('CAST_FIELD_UNKNOWN', key, `unknown field '${key}'`);
    }
  }

  if (typeof input.player_id !== 'string' || input.player_id.trim() === '') {
    add('CAST_FIELD_MISSING', 'player_id', `'player_id' is required`);
  }

  for (const field of ['mission_id', 'slot_id', 'character_id'] as const) {
    if (input[field] === undefined) {
      add('CAST_FIELD_MISSING', field, `'${field}' is required`);
    } else if (!isValidSlug(input[field])) {
      add('CAST_SLUG_INVALID', field, `'${field}' must be a valid slug`);
    }
  }

  if (
    typeof input.template_version !== 'number' ||
    !Number.isSafeInteger(input.template_version) ||
    input.template_version < 1
  ) {
    add('CAST_VERSION_INVALID', 'template_version', `'template_version' must be a positive integer`);
  }

  if (
    typeof input.cast_at !== 'string' ||
    !ISO_TIMESTAMP_RE.test(input.cast_at) ||
    Number.isNaN(Date.parse(input.cast_at))
  ) {
    add('CAST_TIMESTAMP_INVALID', 'cast_at', `'cast_at' must be a valid ISO timestamp`);
  }

  return createValidationResult(issues);
}
