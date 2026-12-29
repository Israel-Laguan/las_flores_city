// api/planning/src/validate/tier1-shape-checker.ts
// SC-603: Tier-1 shape checks on PlanDelta[] in the review step before approval.

import {
  createValidationResult,
  validateActivityDef,
  validateDialogueDef,
  validateMobPool,
  validateFactDef,
  validateWritableFlagSlug,
  validatePersonalityPool,
  validatePlanDeltaShape,
  validateScene,
  validateSceneOverlay,
  type PlanDelta,
  type ValidationIssue,
  type ValidationResult,
} from '@las-flores/api-contracts';
import { deltaKey } from '../plan/merge-delta.js';

export const TIER1_ISSUE_CODES = {
  PLAN_DELTA_DUPLICATE: 'PLAN_DELTA_DUPLICATE',
  PLAN_DELTA_SLUG_MISMATCH: 'PLAN_DELTA_SLUG_MISMATCH',
  PLAN_FLAG_MEANING_MISSING: 'PLAN_FLAG_MEANING_MISSING',
  PLAN_FLAG_SEMANTICS_INVALID: 'PLAN_FLAG_SEMANTICS_INVALID',
  PLAN_FLAG_UNKNOWN_KEY: 'PLAN_FLAG_UNKNOWN_KEY',
  PLAN_ENTITY_SHAPE_ERROR: 'PLAN_ENTITY_SHAPE_ERROR',
} as const;

export type Tier1IssueCode = string;

const FLAG_ALLOWED_KEYS = new Set(['slug', 'meaning', 'semantics']);

function validateFlagPayload(payload: Record<string, unknown>, basePath: string, issues: ValidationIssue[]): void {
  for (const key of Object.keys(payload)) {
    if (!FLAG_ALLOWED_KEYS.has(key)) {
      issues.push({
        code: TIER1_ISSUE_CODES.PLAN_FLAG_UNKNOWN_KEY,
        path: `${basePath}.${key}`,
        message: `unknown flag field '${key}'`,
        severity: 'error',
      });
    }
  }
  if (typeof payload.slug !== 'string') {
    issues.push({
      code: TIER1_ISSUE_CODES.PLAN_ENTITY_SHAPE_ERROR,
      path: `${basePath}.slug`,
      message: 'flag slug must be a string',
      severity: 'error',
    });
  } else {
    try {
      validateWritableFlagSlug(payload.slug);
    } catch (err) {
      issues.push({
        code: TIER1_ISSUE_CODES.PLAN_ENTITY_SHAPE_ERROR,
        path: `${basePath}.slug`,
        message: err instanceof Error ? err.message : 'invalid flag slug',
        severity: 'error',
      });
    }
  }
  if (typeof payload.meaning !== 'string' || payload.meaning.trim().length === 0) {
    issues.push({
      code: TIER1_ISSUE_CODES.PLAN_FLAG_MEANING_MISSING,
      path: `${basePath}.meaning`,
      message: 'flag meaning must be a non-empty string',
      severity: 'error',
    });
  }
  if (payload.semantics !== 'latching' && payload.semantics !== 'tracking') {
    issues.push({
      code: TIER1_ISSUE_CODES.PLAN_FLAG_SEMANTICS_INVALID,
      path: `${basePath}.semantics`,
      message: "flag semantics must be 'latching' or 'tracking'",
      severity: 'error',
    });
  }
}

/** Runs tier-1 structural validation across every delta in a plan. */
export function checkTier1PlanShapes(deltas: readonly PlanDelta[]): ValidationResult<Tier1IssueCode> {
  const issues: ValidationIssue<Tier1IssueCode>[] = [];
  const seen = new Set<string>();

  deltas.forEach((delta, idx) => {
    const prefix = `deltas[${idx}]`;
    const env = validatePlanDeltaShape(delta);
    for (const i of env.issues) {
      issues.push({ ...i, path: i.path ? `${prefix}.${i.path}` : prefix });
    }
    if (!env.valid) return;

    const key = deltaKey(delta.entity_type, delta.entity_slug);
    if (seen.has(key)) {
      issues.push({
        code: TIER1_ISSUE_CODES.PLAN_DELTA_DUPLICATE,
        path: prefix,
        message: `duplicate delta for ${key}`,
        severity: 'error',
      });
    }
    seen.add(key);

    if (delta.op !== 'ADD' || !delta.payload) return;
    const payloadPath = `${prefix}.payload`;
    const slugField = delta.entity_type === 'fact' ? 'fact_id' : 'slug';
    const payloadSlug = delta.payload[slugField];
    if (typeof payloadSlug === 'string' && payloadSlug !== delta.entity_slug) {
      issues.push({
        code: TIER1_ISSUE_CODES.PLAN_DELTA_SLUG_MISMATCH,
        path: `${payloadPath}.${slugField}`,
        message: `payload.${slugField} '${payloadSlug}' does not match entity_slug '${delta.entity_slug}'`,
        severity: 'error',
      });
    }

    const forward = (res: ValidationResult) => {
      for (const i of res.issues) {
        issues.push({ ...i, path: i.path ? `${payloadPath}.${i.path}` : payloadPath });
      }
    };

    if (delta.entity_type === 'scene_def') forward(validateScene(delta.payload));
    else if (delta.entity_type === 'scene_overlay') forward(validateSceneOverlay(delta.payload));
    else if (delta.entity_type === 'dialogue') forward(validateDialogueDef(delta.payload));
    else if (delta.entity_type === 'personality_pool') forward(validatePersonalityPool(delta.payload));
    else if (delta.entity_type === 'fact') forward(validateFactDef(delta.payload));
    else if (delta.entity_type === 'activity_def') forward(validateActivityDef(delta.payload));
    else if (delta.entity_type === 'mob_pool') forward(validateMobPool(delta.payload));
    else if (delta.entity_type === 'flag') validateFlagPayload(delta.payload, payloadPath, issues);
  });

  return createValidationResult(issues);
}
