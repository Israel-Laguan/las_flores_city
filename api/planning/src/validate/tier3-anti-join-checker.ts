// api/planning/src/validate/tier3-anti-join-checker.ts
// SC-E7: Pure Tier-3 anti-join checker over projected EntityEdgeRow[] graphs.

import {
  canonFlagHeroine,
  createValidationResult,
  type EntityEdgeRow,
  type ValidationIssue,
  type ValidationResult,
} from '@las-flores/api-contracts';

export const TIER3_ISSUE_CODES = {
  TIER3_FLAG_READ_WITHOUT_WRITER: 'TIER3_FLAG_READ_WITHOUT_WRITER',
  TIER3_FLAG_WRITTEN_NEVER_READ: 'TIER3_FLAG_WRITTEN_NEVER_READ',
  TIER3_DANGLING_EDGE_TARGET: 'TIER3_DANGLING_EDGE_TARGET',
  TIER3_ORPHAN_OVERLAY: 'TIER3_ORPHAN_OVERLAY',
} as const;

export type Tier3IssueCode = (typeof TIER3_ISSUE_CODES)[keyof typeof TIER3_ISSUE_CODES];

export interface Tier3AntiJoinInput {
  readonly edges: readonly EntityEdgeRow[];
  /** Optional known canon/plan entity slugs keyed by entity type (e.g. scene_def, flag, character, location, dialogue). */
  readonly knownTargets?: Readonly<Record<string, ReadonlySet<string>>>;
  /** When true, flags read without any writer in the graph are emitted as 'error' instead of 'warning'. */
  readonly strictFlags?: boolean;
}

/**
 * Runs Tier-3 anti-join checks over projected EntityEdgeRow[]:
 * 1. Flags with `requires_flag` edges but no `sets_flag`/`clears_flag` writer.
 * 2. Flags with `sets_flag`/`clears_flag` edges but no `requires_flag` reader.
 * 3. `overlays_scene` edges pointing to a `scene_def` absent from `knownTargets.scene_def`.
 * 4. Any edge whose `(to_type, to_slug)` is absent from `knownTargets[to_type]`.
 */
export function checkTier3AntiJoins(input: Tier3AntiJoinInput): ValidationResult<Tier3IssueCode> {
  const issues: ValidationIssue<Tier3IssueCode>[] = [];
  const readFlags = new Set<string>();
  const writtenFlags = new Set<string>();

  for (const e of input.edges) {
    if (e.to_type === 'flag') {
      if (e.edge_kind === 'requires_flag') readFlags.add(e.to_slug);
      else if (e.edge_kind === 'sets_flag' || e.edge_kind === 'clears_flag') writtenFlags.add(e.to_slug);
    }

    // Canon flags are derived at runtime: reading one needs no definition and no writer.
    if (e.edge_kind === 'requires_flag' && canonFlagHeroine(e.to_slug) !== undefined) continue;
    const known =
      input.knownTargets && Object.hasOwn(input.knownTargets, e.to_type)
        ? input.knownTargets[e.to_type]
        : undefined;
    if (known && !known.has(e.to_slug)) {
      if (e.edge_kind === 'overlays_scene' && e.to_type === 'scene_def') {
        issues.push({
          code: TIER3_ISSUE_CODES.TIER3_ORPHAN_OVERLAY,
          path: `scene_overlay:${e.from_slug}.base_scene_slug`,
          message: `overlay '${e.from_slug}' targets missing scene_def '${e.to_slug}'`,
          severity: 'error',
        });
      } else {
        issues.push({
          code: TIER3_ISSUE_CODES.TIER3_DANGLING_EDGE_TARGET,
          path: `${e.from_type}:${e.from_slug}.${e.edge_kind}`,
          message: `dangling ${e.edge_kind} target ${e.to_type} '${e.to_slug}'`,
          severity: 'error',
        });
      }
    }
  }

  for (const flagSlug of readFlags) {
    if (!writtenFlags.has(flagSlug) && canonFlagHeroine(flagSlug) === undefined) {
      issues.push({
        code: TIER3_ISSUE_CODES.TIER3_FLAG_READ_WITHOUT_WRITER,
        path: `flag:${flagSlug}`,
        message: `flag '${flagSlug}' is read via requires_flag but never written by sets_flag/clears_flag`,
        severity: input.strictFlags ? 'error' : 'warning',
      });
    }
  }

  for (const flagSlug of writtenFlags) {
    if (!readFlags.has(flagSlug)) {
      issues.push({
        code: TIER3_ISSUE_CODES.TIER3_FLAG_WRITTEN_NEVER_READ,
        path: `flag:${flagSlug}`,
        message: `flag '${flagSlug}' is written but never read via requires_flag`,
        severity: 'warning',
      });
    }
  }

  return createValidationResult(issues);
}
