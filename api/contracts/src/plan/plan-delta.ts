// api/contracts/src/plan/plan-delta.ts
// SC-601 / SC-602: Scene-shaped plan deltas and intake proposal contracts.

import { isValidSlug } from '../scene/slug.js';
import { createValidationResult, type ValidationIssue, type ValidationResult } from '../validation/issue.js';

export const PLAN_ENTITY_TYPES = [
  'scene_def',
  'scene_overlay',
  'dialogue',
  'flag',
  'character',
  'location',
  'personality_pool',
  'fact',
  'item',
] as const;

export type PlanEntityType = (typeof PLAN_ENTITY_TYPES)[number];

export const PLAN_DELTA_OPS = ['ADD', 'MODIFY', 'DELETE'] as const;
export type PlanDeltaOp = (typeof PLAN_DELTA_OPS)[number];

export interface PlanDelta {
  entity_type: PlanEntityType;
  entity_slug: string;
  op: PlanDeltaOp;
  payload: Record<string, unknown> | null;
  /** Optional sha256 of canon at authoring time; omitting it opts out of stale-hash checks. */
  base_hash?: string | null;
  position: number;
}

export interface SceneShapedProposal {
  title: string;
  description: string;
  scene: Record<string, unknown>;
  dialogues?: ReadonlyArray<Record<string, unknown>>;
  flags?: ReadonlyArray<Record<string, unknown>>;
  overlays?: ReadonlyArray<Record<string, unknown>>;
  facts?: ReadonlyArray<Record<string, unknown>>;
}

export const PLAN_DELTA_ISSUE_CODES = {
  PLAN_DELTA_NOT_OBJECT: 'PLAN_DELTA_NOT_OBJECT',
  PLAN_DELTA_ENTITY_TYPE_INVALID: 'PLAN_DELTA_ENTITY_TYPE_INVALID',
  PLAN_DELTA_SLUG_INVALID: 'PLAN_DELTA_SLUG_INVALID',
  PLAN_DELTA_OP_INVALID: 'PLAN_DELTA_OP_INVALID',
  PLAN_DELTA_PAYLOAD_INVALID: 'PLAN_DELTA_PAYLOAD_INVALID',
  PLAN_DELTA_BASE_HASH_INVALID: 'PLAN_DELTA_BASE_HASH_INVALID',
  PLAN_DELTA_POSITION_INVALID: 'PLAN_DELTA_POSITION_INVALID',
} as const;

export type PlanDeltaIssueCode = (typeof PLAN_DELTA_ISSUE_CODES)[keyof typeof PLAN_DELTA_ISSUE_CODES];

const SHA256_HEX = /^[0-9a-f]{64}$/;
const ENTITY_TYPE_SET: ReadonlySet<string> = new Set(PLAN_ENTITY_TYPES);
const OP_SET: ReadonlySet<string> = new Set(PLAN_DELTA_OPS);

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const safeStr = (v: unknown): string =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v == null ? String(v) : typeof v;

/** Validates the structural envelope of a single PlanDelta. */
export function validatePlanDeltaShape(raw: unknown): ValidationResult<PlanDeltaIssueCode> {
  const issues: ValidationIssue<PlanDeltaIssueCode>[] = [];
  const err = (code: PlanDeltaIssueCode, path: string, message: string) =>
    issues.push({ code, path, message, severity: 'error' });

  if (!isPlainObject(raw)) {
    err(PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_NOT_OBJECT, '', 'plan delta must be an object');
    return createValidationResult(issues);
  }

  if (typeof raw.entity_type !== 'string' || !ENTITY_TYPE_SET.has(raw.entity_type)) {
    err(
      PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_ENTITY_TYPE_INVALID,
      'entity_type',
      `invalid entity_type '${safeStr(raw.entity_type)}'`,
    );
  }

  if (!isValidSlug(raw.entity_slug)) {
    err(
      PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_SLUG_INVALID,
      'entity_slug',
      `invalid entity_slug '${safeStr(raw.entity_slug)}'`,
    );
  }

  if (typeof raw.op !== 'string' || !OP_SET.has(raw.op)) {
    err(PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_OP_INVALID, 'op', `invalid op '${safeStr(raw.op)}'`);
  } else if (raw.op === 'ADD') {
    if (!isPlainObject(raw.payload)) {
      err(PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_PAYLOAD_INVALID, 'payload', 'ADD delta requires an object payload');
    }
  } else if (raw.op === 'MODIFY') {
    if (!isPlainObject(raw.payload) || Object.keys(raw.payload).length === 0) {
      err(PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_PAYLOAD_INVALID, 'payload', 'MODIFY delta requires a non-empty object patch');
    }
  } else if (raw.op === 'DELETE') {
    if (raw.payload !== null) {
      err(PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_PAYLOAD_INVALID, 'payload', 'DELETE delta payload must be null');
    }
  }

  if (raw.base_hash !== undefined && raw.base_hash !== null) {
    if (typeof raw.base_hash !== 'string' || !SHA256_HEX.test(raw.base_hash)) {
      err(
        PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_BASE_HASH_INVALID,
        'base_hash',
        'base_hash must be a 64-char lowercase hex sha256',
      );
    }
  }

  if (typeof raw.position !== 'number' || !Number.isInteger(raw.position) || raw.position < 0) {
    err(
      PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_POSITION_INVALID,
      'position',
      'position must be a non-negative integer',
    );
  }

  return createValidationResult(issues);
}
