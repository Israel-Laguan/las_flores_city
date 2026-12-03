// api/planning/src/validate/review-plan.ts
// SC-605 / SC-1008: Unified plan-time review orchestrating Tier-1, Tier-2, Metagame, Inventory, and TB-cost checkers.

import {
  validateFactDef,
  validateItemEvent,
  type DialogueDef,
  type FactDef,
  type ItemEvent,
  type PlanDelta,
  type ValidationIssue,
} from '@las-flores/api-contracts';
import { projectKnowsFactEdges, type KnowledgeProjectionInput } from '../edges/knowledge-projection.js';
import { checkInventoryConsistency } from './inventory-checker.js';
import { checkMetagame, type FactAssertion } from './metagame-checker.js';
import { checkDialogueTbCost, type TimeProseAssistPort } from './tb-cost-checker.js';
import { checkTier1PlanShapes } from './tier1-shape-checker.js';
import { checkTier2PlanRefs, type PlanCanonLookup } from './tier2-ref-checker.js';

export interface PlanReviewInput {
  readonly deltas: readonly PlanDelta[];
  readonly facts?: readonly FactDef[];
  readonly exposures?: KnowledgeProjectionInput['exposures'];
  readonly assertions?: readonly FactAssertion[];
  readonly beatOrder?: readonly string[];
  readonly itemEvents?: readonly ItemEvent[];
  readonly timeProseAssist?: TimeProseAssistPort;
}

export interface PlanReviewReport {
  readonly ok: boolean;
  readonly issues: ValidationIssue[];
  readonly counts: {
    readonly error: number;
    readonly warning: number;
    readonly hint: number;
  };
}

/** Runs all plan-time checkers (SC-603, SC-604, SC-1003, SC-1005, SC-1006/1007). */
export async function reviewPlan(
  input: PlanReviewInput,
  lookup: PlanCanonLookup,
): Promise<PlanReviewReport> {
  const issues: ValidationIssue[] = [];

  issues.push(...checkTier1PlanShapes(input.deltas).issues);

  const tier2 = await checkTier2PlanRefs(input.deltas, lookup);
  issues.push(...tier2.issues);

  const factMap = new Map<string, FactDef>();
  for (const f of input.facts ?? []) factMap.set(f.fact_id, f);
  for (const d of input.deltas) {
    if (d.entity_type === 'fact' && d.op === 'ADD' && d.payload && validateFactDef(d.payload).valid) {
      const f = d.payload as unknown as FactDef;
      factMap.set(f.fact_id, f);
    }
  }
  const facts = [...factMap.values()];
  if (input.assertions && input.assertions.length > 0) {
    const edges = projectKnowsFactEdges({ facts, exposures: input.exposures ?? [] });
    issues.push(
      ...checkMetagame({
        facts,
        edges,
        assertions: input.assertions,
        beatOrder: input.beatOrder,
      }).issues,
    );
  }

  if (input.itemEvents && input.itemEvents.length > 0) {
    input.itemEvents.forEach((ev, idx) => {
      for (const i of validateItemEvent(ev).issues) {
        issues.push({ ...i, path: i.path ? `itemEvents[${idx}].${i.path}` : `itemEvents[${idx}]` });
      }
    });
    issues.push(...checkInventoryConsistency(input.itemEvents).issues);
  }

  for (const d of input.deltas) {
    if (d.entity_type === 'dialogue' && d.op === 'ADD' && d.payload) {
      const tbRes = await checkDialogueTbCost(d.payload as unknown as DialogueDef, {
        assist: input.timeProseAssist,
      });
      for (const i of tbRes.issues) {
        issues.push({ ...i, path: `dialogue:${d.entity_slug}.${i.path}` });
      }
    }
  }

  let error = 0;
  let warning = 0;
  let hint = 0;
  for (const i of issues) {
    if (i.severity === 'error') error++;
    else if (i.severity === 'warning') warning++;
    else hint++;
  }

  return { ok: error === 0, issues, counts: { error, warning, hint } };
}
