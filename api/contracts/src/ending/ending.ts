// api/contracts/src/ending/ending.ts
// #166: Season Ending contract for the Ending Codex (runtime.discovered_endings).

import {
  checkRelationshipGate,
  relationshipGateFromJSON,
  relationshipGateToJSON,
  type RelationshipGate,
} from '../gate/relationship-gate.js';
import { isValidSlug } from '../scene/slug.js';
import { createValidationResult, type ValidationIssue, type ValidationResult } from '../validation/issue.js';

export const ENDING_SCHEMA_VERSION = 1 as const;

export const ENDING_KINDS = ['romance', 'friend', 'rival', 'distant', 'beyond_repair'] as const;
export type EndingKind = (typeof ENDING_KINDS)[number];

export interface Ending {
  id: string;
  character: string;
  kind: EndingKind;
  gate: RelationshipGate;
  season?: string;
}

export const ENDING_JSON_KEYS = ['character', 'gate', 'id', 'kind', 'schema_version', 'season'] as const;
export const ENDING_REQUIRED_KEYS = ['character', 'gate', 'id', 'kind', 'schema_version'] as const;

export const ENDING_ISSUE_CODES = {
  ENDING_NOT_OBJECT: 'ENDING_NOT_OBJECT',
  ENDING_FIELD_UNKNOWN: 'ENDING_FIELD_UNKNOWN',
  ENDING_FIELD_MISSING: 'ENDING_FIELD_MISSING',
  ENDING_SCHEMA_VERSION_MISMATCH: 'ENDING_SCHEMA_VERSION_MISMATCH',
  ENDING_ID_INVALID: 'ENDING_ID_INVALID',
  ENDING_CHARACTER_INVALID: 'ENDING_CHARACTER_INVALID',
  ENDING_SEASON_INVALID: 'ENDING_SEASON_INVALID',
  ENDING_KIND_INVALID: 'ENDING_KIND_INVALID',
  ENDING_GATE_INVALID: 'ENDING_GATE_INVALID',
} as const;

export type EndingIssueCode = (typeof ENDING_ISSUE_CODES)[keyof typeof ENDING_ISSUE_CODES];
export type EndingIssue = ValidationIssue<EndingIssueCode>;
export type EndingValidationResult = ValidationResult<EndingIssueCode>;

export class InvalidEndingError extends Error {
  constructor(readonly issues: EndingIssue[]) {
    super(`invalid ending: ${issues.map((i) => `${i.path || '<root>'}: ${i.message}`).join('; ')}`);
    this.name = 'InvalidEndingError';
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function validateEnding(input: unknown): EndingValidationResult {
  const issues: EndingIssue[] = [];
  const add = (code: EndingIssueCode, path: string, message: string) =>
    issues.push({ code, path, message, severity: 'error' });

  if (!isPlainObject(input)) {
    add('ENDING_NOT_OBJECT', '', 'ending must be a plain object');
    return createValidationResult(issues);
  }

  for (const key of Object.keys(input)) {
    if (!(ENDING_JSON_KEYS as readonly string[]).includes(key)) {
      add('ENDING_FIELD_UNKNOWN', key, `unknown field '${key}'`);
    }
  }
  for (const key of ENDING_REQUIRED_KEYS) {
    if (input[key] === undefined) {
      add('ENDING_FIELD_MISSING', key, `'${key}' is required`);
    }
  }

  if (input.schema_version !== undefined && input.schema_version !== ENDING_SCHEMA_VERSION) {
    add('ENDING_SCHEMA_VERSION_MISMATCH', 'schema_version', `'schema_version' must be ${ENDING_SCHEMA_VERSION}`);
  }
  if (input.id !== undefined && !isValidSlug(input.id)) {
    add('ENDING_ID_INVALID', 'id', `'id' must be an identifier-valid slug`);
  }
  if (input.character !== undefined && !isValidSlug(input.character)) {
    add('ENDING_CHARACTER_INVALID', 'character', `'character' must be an identifier-valid slug`);
  }
  if (input.season !== undefined && !isValidSlug(input.season)) {
    add('ENDING_SEASON_INVALID', 'season', `'season' must be an identifier-valid slug`);
  }
  if (
    input.kind !== undefined &&
    (typeof input.kind !== 'string' || !(ENDING_KINDS as readonly string[]).includes(input.kind))
  ) {
    add('ENDING_KIND_INVALID', 'kind', `invalid ending kind '${String(input.kind)}'`);
  }
  if (input.gate !== undefined) {
    for (const gi of checkRelationshipGate(input.gate, 'gate')) {
      add('ENDING_GATE_INVALID', gi.path, `${gi.code}: ${gi.message}`);
    }
  }

  return createValidationResult(issues);
}

export function endingFromJSON(input: unknown): Ending {
  const res = validateEnding(input);
  if (!res.valid) throw new InvalidEndingError(res.issues);
  const raw = input as Record<string, unknown>;
  const ending: Ending = {
    id: raw.id as string,
    character: raw.character as string,
    kind: raw.kind as EndingKind,
    gate: relationshipGateFromJSON(raw.gate),
  };
  if (raw.season !== undefined) ending.season = raw.season as string;
  return ending;
}

export function endingToJSON(ending: Ending): Record<string, unknown> {
  const out: Record<string, unknown> = {
    character: ending.character,
    gate: relationshipGateToJSON(ending.gate),
    id: ending.id,
    kind: ending.kind,
    schema_version: ENDING_SCHEMA_VERSION,
  };
  if (ending.season !== undefined) out.season = ending.season;
  return out;
}
