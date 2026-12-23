// api/planning/src/validate/relationship-delta-checker.ts
// SC-812: relationship deltas are only meaningful for NAMED characters. A delta authored on a
// cameo or mob is a reference error (runtime drops it, never stores it — SC-811).

import { createValidationResult, type ContentTier, type DialogueDef, type ValidationIssue, type ValidationResult } from '@las-flores/api-contracts';

export const RELATIONSHIP_DELTA_ISSUE_CODES = {
  RELDELTA_TARGET_NOT_NAMED: 'RELDELTA_TARGET_NOT_NAMED',
  RELDELTA_TARGET_UNKNOWN: 'RELDELTA_TARGET_UNKNOWN',
} as const;
export type RelationshipDeltaIssueCode = (typeof RELATIONSHIP_DELTA_ISSUE_CODES)[keyof typeof RELATIONSHIP_DELTA_ISSUE_CODES];

/** Checks every node/choice relationship effect target against the character tier map. */
export function checkRelationshipDeltaTargets(
  dialogue: Pick<DialogueDef, 'nodes'>,
  tierOf: (characterSlug: string) => ContentTier | undefined,
): ValidationResult<RelationshipDeltaIssueCode> {
  const issues: ValidationIssue<RelationshipDeltaIssueCode>[] = [];
  const check = (delta: Record<string, unknown> | undefined, path: string) => {
    for (const slug of Object.keys(delta ?? {})) {
      const tier = tierOf(slug);
      if (tier === undefined) {
        issues.push({ code: 'RELDELTA_TARGET_UNKNOWN', path: `${path}.${slug}`, message: `unknown character '${slug}'`, severity: 'error' });
      } else if (tier !== 'named') {
        issues.push({ code: 'RELDELTA_TARGET_NOT_NAMED', path: `${path}.${slug}`, message: `relationship delta on ${tier} '${slug}' is dropped at runtime`, severity: 'error' });
      }
    }
  };
  for (const [id, node] of Object.entries(dialogue.nodes)) {
    for (const key of ['relationship_delta', 'relationship_set'] as const) {
      check(node.effects?.[key], `nodes.${id}.effects.${key}`);
      node.choices?.forEach((c, i) => check(c.effects?.[key], `nodes.${id}.choices[${i}].effects.${key}`));
    }
  }
  return createValidationResult(issues);
}
