// api/contracts/src/asset/mob-pool.ts
// SC-805: a mob pool OWNS a shared look set. Characters reach it through a
// `character_uses_pool` edge; there are no per-character asset rows for mobs.

import { isValidSlug } from '../scene/slug.js';
import { createValidationResult, issuePath, type ValidationIssue, type ValidationResult } from '../validation/issue.js';

export interface MobPool {
  slug: string;
  /** Look slugs owned by this pool (owner_kind `mob_pool`, owner_slug = pool slug). */
  looks: string[];
}

export const MOB_POOL_ISSUE_CODES = {
  MOB_POOL_NOT_OBJECT: 'MOB_POOL_NOT_OBJECT',
  MOB_POOL_SLUG_INVALID: 'MOB_POOL_SLUG_INVALID',
  MOB_POOL_LOOKS_INVALID: 'MOB_POOL_LOOKS_INVALID',
  MOB_POOL_LOOK_DUPLICATE: 'MOB_POOL_LOOK_DUPLICATE',
  MOB_POOL_FIELD_UNKNOWN: 'MOB_POOL_FIELD_UNKNOWN',
} as const;
export type MobPoolIssueCode = (typeof MOB_POOL_ISSUE_CODES)[keyof typeof MOB_POOL_ISSUE_CODES];

const err = (code: MobPoolIssueCode, path: string, message: string): ValidationIssue<MobPoolIssueCode> => ({
  code,
  path,
  message,
  severity: 'error',
});

/** Validates a mob pool: strict keys, valid slug, non-empty unique valid look slugs. */
export function validateMobPool(raw: unknown): ValidationResult<MobPoolIssueCode> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return createValidationResult([err('MOB_POOL_NOT_OBJECT', '', 'mob pool must be an object')]);
  }
  const o = raw as Record<string, unknown>;
  const issues: ValidationIssue<MobPoolIssueCode>[] = [];
  for (const k of Object.keys(o)) {
    if (k !== 'slug' && k !== 'looks') issues.push(err('MOB_POOL_FIELD_UNKNOWN', k, `unknown field '${k}'`));
  }
  if (!isValidSlug(o.slug)) issues.push(err('MOB_POOL_SLUG_INVALID', 'slug', 'slug must be a valid slug'));
  if (!Array.isArray(o.looks) || o.looks.length === 0) {
    issues.push(err('MOB_POOL_LOOKS_INVALID', 'looks', 'looks must be a non-empty array'));
  } else {
    const seen = new Set<unknown>();
    o.looks.forEach((l, i) => {
      if (!isValidSlug(l)) issues.push(err('MOB_POOL_LOOKS_INVALID', issuePath('looks', i), 'look must be a valid slug'));
      else if (seen.has(l)) issues.push(err('MOB_POOL_LOOK_DUPLICATE', issuePath('looks', i), `duplicate look '${l}'`));
      else seen.add(l);
    });
  }
  return createValidationResult(issues);
}
