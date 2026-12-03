// api/contracts/src/knowledge/knowledge-ledger.ts
// SC-1001: Explicit-only knowledge ledger contract (per SC-S8 spike verdict).

import { isValidSlug } from '../scene/slug.js';
import { createValidationResult, type ValidationIssue, type ValidationResult } from '../validation/issue.js';

export const PLAYER_CHARACTER_ID = 'player' as const;
export const ACQUIRED_VIA_VALUES = ['witnessed', 'told', 'inferred'] as const;
export type AcquiredVia = (typeof ACQUIRED_VIA_VALUES)[number];

/** Registered secret / narrative fact. Authored once per secret. */
export interface FactDef {
  readonly fact_id: string;
  readonly summary: string;
  readonly owner_character_id?: string;
  readonly story_beat?: string;
}

/** In-memory knows_fact record. */
export interface CharacterKnowsFact {
  readonly character_id: string;
  readonly fact_id: string;
  readonly source_scene: string;
  readonly acquired_via: AcquiredVia;
  readonly story_beat?: string;
}

/** Authored on dialogue nodes / overlays / scenes: the only way exposure is recorded. */
export interface FactExposure {
  readonly fact_refs: readonly string[];
  readonly source_scene: string;
  readonly acquired_via?: Exclude<AcquiredVia, 'inferred'>;
  readonly audience?: 'scene' | readonly string[];
  readonly excluded?: readonly string[];
  readonly story_beat?: string;
  readonly is_thought_only?: boolean;
}

/** Projected entity_edges row for edge_kind = 'knows_fact'. */
export interface KnowsFactEdgeRow {
  readonly from_type: 'character';
  readonly from_slug: string;
  readonly edge_kind: 'knows_fact';
  readonly to_type: 'fact';
  readonly to_slug: string;
  readonly attrs: {
    readonly source_scene: string;
    readonly acquired_via: AcquiredVia;
    readonly story_beat?: string;
  };
}

export const FACT_ISSUE_CODES = {
  FACT_NOT_OBJECT: 'FACT_NOT_OBJECT',
  FACT_ID_INVALID: 'FACT_ID_INVALID',
  FACT_SUMMARY_MISSING: 'FACT_SUMMARY_MISSING',
  FACT_OWNER_INVALID: 'FACT_OWNER_INVALID',
  FACT_STORY_BEAT_INVALID: 'FACT_STORY_BEAT_INVALID',
} as const;

export type FactIssueCode = (typeof FACT_ISSUE_CODES)[keyof typeof FACT_ISSUE_CODES];

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const safeStr = (v: unknown): string =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v == null ? String(v) : typeof v;

/** Validates a FactDef registry entry. */
export function validateFactDef(raw: unknown): ValidationResult<FactIssueCode> {
  const issues: ValidationIssue<FactIssueCode>[] = [];
  const err = (code: FactIssueCode, path: string, message: string) =>
    issues.push({ code, path, message, severity: 'error' });

  if (!isPlainObject(raw)) {
    err(FACT_ISSUE_CODES.FACT_NOT_OBJECT, '', 'fact definition must be an object');
    return createValidationResult(issues);
  }

  if (!isValidSlug(raw.fact_id)) {
    err(FACT_ISSUE_CODES.FACT_ID_INVALID, 'fact_id', `invalid fact_id '${safeStr(raw.fact_id)}'`);
  }

  if (typeof raw.summary !== 'string' || raw.summary.trim().length === 0) {
    err(FACT_ISSUE_CODES.FACT_SUMMARY_MISSING, 'summary', 'summary must be a non-empty string');
  }

  if (raw.owner_character_id !== undefined && !isValidSlug(raw.owner_character_id)) {
    err(
      FACT_ISSUE_CODES.FACT_OWNER_INVALID,
      'owner_character_id',
      `invalid owner_character_id '${safeStr(raw.owner_character_id)}'`,
    );
  }

  if (raw.story_beat !== undefined && !isValidSlug(raw.story_beat)) {
    err(FACT_ISSUE_CODES.FACT_STORY_BEAT_INVALID, 'story_beat', `invalid story_beat '${safeStr(raw.story_beat)}'`);
  }

  return createValidationResult(issues);
}
