// api/contracts/src/activity/activity-def.ts
// SC-801: activity catalog. An activity is a presentation tag on a role slot (what the
// character is doing); idle is the ABSENCE of an activity (`activity_slug` omitted), never a verb.
// All activities are `completion.type = 'none'`: the server never tracks duration.

import { isValidSlug } from '../scene/slug.js';
import { createValidationResult, issuePath, type ValidationIssue, type ValidationResult } from '../validation/issue.js';

export const ACTIVITY_VERBS = ['talk', 'work', 'wander', 'wait'] as const;
export type ActivityVerb = (typeof ACTIVITY_VERBS)[number];

export interface ActivityDef {
  slug: string;
  verb: ActivityVerb;
  completion: { type: 'none' };
}

export const ACTIVITY_ISSUE_CODES = {
  ACTIVITY_NOT_OBJECT: 'ACTIVITY_NOT_OBJECT',
  ACTIVITY_CATALOG_NOT_ARRAY: 'ACTIVITY_CATALOG_NOT_ARRAY',
  ACTIVITY_SLUG_INVALID: 'ACTIVITY_SLUG_INVALID',
  ACTIVITY_VERB_INVALID: 'ACTIVITY_VERB_INVALID',
  ACTIVITY_COMPLETION_INVALID: 'ACTIVITY_COMPLETION_INVALID',
  ACTIVITY_FIELD_UNKNOWN: 'ACTIVITY_FIELD_UNKNOWN',
  ACTIVITY_DUPLICATE_SLUG: 'ACTIVITY_DUPLICATE_SLUG',
} as const;
export type ActivityIssueCode = (typeof ACTIVITY_ISSUE_CODES)[keyof typeof ACTIVITY_ISSUE_CODES];

const KEYS = new Set(['slug', 'verb', 'completion']);

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const err = (code: ActivityIssueCode, path: string, message: string): ValidationIssue<ActivityIssueCode> => ({
  code,
  path,
  message,
  severity: 'error',
});

/** Validates one activity definition. `path` prefixes every issue path. */
export function validateActivityDef(raw: unknown, path = ''): ValidationResult<ActivityIssueCode> {
  if (!isPlainObject(raw)) {
    return createValidationResult([err('ACTIVITY_NOT_OBJECT', path, 'activity must be an object')]);
  }
  const at = (k: string) => (path ? issuePath(path, k) : k);
  const issues: ValidationIssue<ActivityIssueCode>[] = [];
  for (const k of Object.keys(raw)) {
    if (!KEYS.has(k)) issues.push(err('ACTIVITY_FIELD_UNKNOWN', at(k), `unknown field '${k}'`));
  }
  if (!isValidSlug(raw.slug)) issues.push(err('ACTIVITY_SLUG_INVALID', at('slug'), 'slug must be a valid slug'));
  if (!(ACTIVITY_VERBS as readonly unknown[]).includes(raw.verb)) {
    issues.push(err('ACTIVITY_VERB_INVALID', at('verb'), `verb must be one of: ${ACTIVITY_VERBS.join(', ')}`));
  }
  if (!isPlainObject(raw.completion) || raw.completion.type !== 'none' || Object.keys(raw.completion).length !== 1) {
    issues.push(err('ACTIVITY_COMPLETION_INVALID', at('completion'), "completion must be exactly { type: 'none' }"));
  }
  return createValidationResult(issues);
}

/** Validates a catalog: every entry valid, slugs unique. */
export function validateActivityCatalog(raw: unknown): ValidationResult<ActivityIssueCode> {
  if (!Array.isArray(raw)) return createValidationResult([err('ACTIVITY_CATALOG_NOT_ARRAY', '', 'catalog must be an array')]);
  const issues: ValidationIssue<ActivityIssueCode>[] = [];
  const seen = new Set<unknown>();
  raw.forEach((entry, i) => {
    issues.push(...validateActivityDef(entry, issuePath(i)).issues);
    const slug = isPlainObject(entry) ? entry.slug : undefined;
    if (isValidSlug(slug)) {
      if (seen.has(slug)) issues.push(err('ACTIVITY_DUPLICATE_SLUG', issuePath(i, 'slug'), `duplicate activity slug '${slug}'`));
      seen.add(slug);
    }
  });
  return createValidationResult(issues);
}
