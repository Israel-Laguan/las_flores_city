// api/planning/src/asset/coverage.ts
// SC-808 / SC-809: compile-time asset coverage report with tier-aware thresholds.
//   named: missing base look (`default`/`default`) is an ERROR; a degraded expression is a warning.
//   cameo: missing base look is an ERROR (unique assets); degradations are hints.
//   mob:   resolved through its pool; an empty/missing pool is an ERROR, degradations are hints.
// Every non-exact resolution is reported with the fallback step that signalled it.

import {
  BASE_LOOK,
  BASE_VARIANT,
  createValidationResult,
  resolveLookVariant,
  type ContentTier,
  type Look,
  type ValidationIssue,
  type ValidationResult,
} from '@las-flores/api-contracts';

export const ASSET_COVERAGE_ISSUE_CODES = {
  ASSET_BASE_LOOK_MISSING: 'ASSET_BASE_LOOK_MISSING',
  ASSET_POOL_MISSING: 'ASSET_POOL_MISSING',
  ASSET_VARIANT_DEGRADED: 'ASSET_VARIANT_DEGRADED',
  ASSET_REQUEST_SUBJECT_UNKNOWN: 'ASSET_REQUEST_SUBJECT_UNKNOWN',
  ASSET_REQUEST_UNRESOLVABLE: 'ASSET_REQUEST_UNRESOLVABLE',
} as const;
export type AssetCoverageIssueCode = (typeof ASSET_COVERAGE_ISSUE_CODES)[keyof typeof ASSET_COVERAGE_ISSUE_CODES];

export interface CoverageSubject {
  character_slug: string;
  tier: ContentTier;
  /** Looks owned by the character (named/cameo). Ignored for mobs. */
  looks: ReadonlyArray<Look>;
  /** Mobs only: the pool slug from the `character_uses_pool` edge, or null when unassigned. */
  pool_slug?: string | null;
}

export interface CoverageRequest {
  character_slug: string;
  look: string;
  variant: string;
}

export interface CoverageInput {
  subjects: ReadonlyArray<CoverageSubject>;
  /** Looks owned by each mob pool, keyed by pool slug. */
  pool_looks: ReadonlyMap<string, ReadonlyArray<Look>>;
  /** (character, look, variant) triples the compiled scenes/dialogues ask for. */
  requests: ReadonlyArray<CoverageRequest>;
}

const DEGRADE_SEVERITY = { named: 'warning', cameo: 'hint', mob: 'hint' } as const;

/** Builds the coverage report. Errors fail the compile; warnings/hints are surfaced only. */
export function checkAssetCoverage(input: CoverageInput): ValidationResult<AssetCoverageIssueCode> {
  const issues: ValidationIssue<AssetCoverageIssueCode>[] = [];
  const add = (code: AssetCoverageIssueCode, path: string, message: string, severity: ValidationIssue['severity']) =>
    issues.push({ code, path, message, severity });

  for (const s of input.subjects) {
    const looks = s.tier === 'mob' ? (s.pool_slug ? input.pool_looks.get(s.pool_slug) : undefined) : s.looks;
    if (s.tier === 'mob' && (!looks || looks.length === 0)) {
      add('ASSET_POOL_MISSING', s.character_slug, `mob '${s.character_slug}' has no resolvable mob pool`, 'error');
      continue;
    }
    if (s.tier !== 'mob' && resolveLookVariant(looks ?? [], { look: BASE_LOOK, variant: BASE_VARIANT }).step !== 'exact') {
      add('ASSET_BASE_LOOK_MISSING', s.character_slug, `${s.tier} '${s.character_slug}' is missing its base look`, 'error');
    }
  }

  const bySlug = new Map(input.subjects.map((s) => [s.character_slug, s]));
  for (const r of input.requests) {
    const s = bySlug.get(r.character_slug);
    if (!s) {
      add('ASSET_REQUEST_SUBJECT_UNKNOWN', r.character_slug, `asset requested for unknown character '${r.character_slug}'`, 'error');
      continue;
    }
    const looks = (s.tier === 'mob' ? input.pool_looks.get(s.pool_slug ?? '') : s.looks) ?? [];
    const res = resolveLookVariant(looks, r);
    if (res.step === 'exact') continue;
    if (res.step === 'missing') {
      add('ASSET_REQUEST_UNRESOLVABLE', `${r.character_slug}/${r.look}/${r.variant}`, `no asset resolves for ${r.look}/${r.variant}`, 'error');
      continue;
    }
    add(
      'ASSET_VARIANT_DEGRADED',
      `${r.character_slug}/${r.look}/${r.variant}`,
      `${r.look}/${r.variant} degraded (${res.step}) to ${res.resolved?.look}/${res.resolved?.variant}`,
      DEGRADE_SEVERITY[s.tier],
    );
  }
  return createValidationResult(issues);
}
