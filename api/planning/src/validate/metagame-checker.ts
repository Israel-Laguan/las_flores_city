// api/planning/src/validate/metagame-checker.ts
// SC-1003: Deterministic metagame checker (tier-3).
// Flags any character asserting a fact not owned by them and not in their knows_fact ledger at story_beat.

import {
  createValidationResult,
  type FactDef,
  type KnowsFactEdgeRow,
  type ValidationIssue,
  type ValidationResult,
} from '@las-flores/api-contracts';

export const METAGAME_ISSUE_CODES = {
  METAGAME_UNKNOWN_FACT: 'METAGAME_UNKNOWN_FACT',
  METAGAME_UNEARNED_FACT: 'METAGAME_UNEARNED_FACT',
} as const;

export type MetagameIssueCode = (typeof METAGAME_ISSUE_CODES)[keyof typeof METAGAME_ISSUE_CODES];

export interface FactAssertion {
  readonly character_id: string;
  readonly fact_id: string;
  readonly location: string;
  readonly story_beat?: string;
}

export interface MetagameCheckInput {
  readonly facts: readonly FactDef[];
  readonly edges: readonly KnowsFactEdgeRow[];
  readonly assertions: readonly FactAssertion[];
  /** Ordered story_beat slugs; earlier index = earlier in narrative. */
  readonly beatOrder?: readonly string[];
}

function beatVisible(
  acquiredBeat: string | undefined,
  requestedBeat: string | undefined,
  beatIndex: ReadonlyMap<string, number>,
): boolean {
  if (!acquiredBeat) return true;
  if (beatIndex.size === 0) return true;
  if (!requestedBeat) return false;
  const acqIdx = beatIndex.get(acquiredBeat);
  const reqIdx = beatIndex.get(requestedBeat);
  if (acqIdx === undefined || reqIdx === undefined) return false;
  return acqIdx <= reqIdx;
}

/** Deterministic metagame checker: ensures speakers never assert unearned secrets. */
export function checkMetagame(input: MetagameCheckInput): ValidationResult<MetagameIssueCode> {
  const issues: ValidationIssue<MetagameIssueCode>[] = [];
  const factMap = new Map(input.facts.map((f) => [f.fact_id, f]));
  const beatIndex = new Map((input.beatOrder ?? []).map((b, i) => [b, i]));

  const edgesByCharFact = new Map<string, KnowsFactEdgeRow[]>();
  for (const edge of input.edges) {
    const k = `${edge.from_slug}|${edge.to_slug}`;
    const list = edgesByCharFact.get(k);
    if (list) list.push(edge);
    else edgesByCharFact.set(k, [edge]);
  }

  for (const a of input.assertions) {
    const fact = factMap.get(a.fact_id);
    if (!fact) {
      issues.push({
        code: METAGAME_ISSUE_CODES.METAGAME_UNKNOWN_FACT,
        path: a.location,
        message: `assertion references unregistered fact '${a.fact_id}'`,
        severity: 'error',
      });
      continue;
    }

    if (fact.owner_character_id === a.character_id) continue;

    const matching = edgesByCharFact.get(`${a.character_id}|${a.fact_id}`) ?? [];
    const earned = matching.some((e) => beatVisible(e.attrs.story_beat, a.story_beat, beatIndex));
    if (!earned) {
      issues.push({
        code: METAGAME_ISSUE_CODES.METAGAME_UNEARNED_FACT,
        path: a.location,
        message: `character '${a.character_id}' asserts '${a.fact_id}' without prior knowledge; add acquisition scene or gate line behind flag`,
        severity: 'error',
      });
    }
  }

  return createValidationResult(issues);
}
