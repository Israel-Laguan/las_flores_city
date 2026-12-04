// api/planning/src/validate/review-plan.ts
// SC-605 / SC-1008: Unified plan-time review orchestrating Tier-1, Tier-2, Metagame, Inventory, and TB-cost checkers.

import {
  validateDialogueDef,
  validateFactDef,
  validateItemEvent,
  validatePlanDeltaShape,
  type ContentTier,
  type DialogueDef,
  type FactDef,
  type ItemEvent,
  type PlanDelta,
  type ValidationIssue,
} from '@las-flores/api-contracts';
import { projectPlanEntityEdges } from '../edges/entity-edges-projection.js';
import { projectKnowsFactEdges, type KnowledgeProjectionInput } from '../edges/knowledge-projection.js';
import { checkRelationshipDeltaTargets } from './relationship-delta-checker.js';
import { checkInventoryConsistency } from './inventory-checker.js';
import { checkMetagame, METAGAME_ISSUE_CODES, type FactAssertion } from './metagame-checker.js';
import { checkGraphReachability } from './reachability-checker.js';
import { checkDialogueTbCost, type TimeProseAssistPort } from './tb-cost-checker.js';
import { checkTier1PlanShapes } from './tier1-shape-checker.js';
import { checkTier2PlanRefs, type PlanCanonLookup } from './tier2-ref-checker.js';
import { checkTier3AntiJoins } from './tier3-anti-join-checker.js';

export interface PlanReviewInput {
  readonly deltas: readonly PlanDelta[];
  readonly facts?: readonly FactDef[];
  readonly exposures?: KnowledgeProjectionInput['exposures'];
  readonly assertions?: readonly FactAssertion[];
  readonly beatOrder?: readonly string[];
  readonly itemEvents?: readonly ItemEvent[];
  readonly timeProseAssist?: TimeProseAssistPort;
  readonly checkEdgesAndReachability?: boolean;
  readonly entryScenes?: readonly string[];
  readonly strictFlags?: boolean;
  readonly knownTargets?: Readonly<Record<string, ReadonlySet<string>>>;
  /** Character slug -> tier. When given, dialogue relationship deltas on non-named characters are errors (SC-812). */
  readonly characterTiers?: Readonly<Record<string, ContentTier>>;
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

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Runs all plan-time checkers (SC-603, SC-604, SC-1003, SC-1005, SC-1006/1007). */
export async function reviewPlan(
  input: PlanReviewInput,
  lookup: PlanCanonLookup,
): Promise<PlanReviewReport> {
  const issues: ValidationIssue[] = [];

  issues.push(...checkTier1PlanShapes(input.deltas).issues);

  const validDeltas = input.deltas.filter((d) => validatePlanDeltaShape(d).valid);
  const tier2 = await checkTier2PlanRefs(validDeltas, lookup);
  issues.push(...tier2.issues);

  const factMap = new Map<string, FactDef>();
  for (const f of input.facts ?? []) factMap.set(f.fact_id, f);
  for (const d of input.deltas) {
    if (!isPlainObject(d)) continue;
    if (d.entity_type === 'fact' && d.op === 'DELETE' && typeof d.entity_slug === 'string') {
      factMap.delete(d.entity_slug);
    } else if (d.entity_type === 'fact' && d.op === 'ADD' && isPlainObject(d.payload) && validateFactDef(d.payload).valid) {
      const f = d.payload as unknown as FactDef;
      factMap.set(f.fact_id, f);
    }
  }
  const facts = [...factMap.values()];

  const validExposures: KnowledgeProjectionInput['exposures'][number][] = [];
  (input.exposures ?? []).forEach((entry, idx) => {
    if (!isPlainObject(entry) || !isPlainObject(entry.exposure) || !Array.isArray(entry.exposure.fact_refs)) {
      issues.push({
        code: 'EXPOSURE_SHAPE_INVALID',
        path: `exposures[${idx}].exposure`,
        message: 'exposure must be an object with a fact_refs array',
        severity: 'error',
      });
      return;
    }
    validExposures.push(entry);
    for (const ref of entry.exposure.fact_refs) {
      if (typeof ref !== 'string' || !factMap.has(ref)) {
        issues.push({
          code: METAGAME_ISSUE_CODES.METAGAME_UNKNOWN_FACT,
          path: `exposures[${idx}].exposure.fact_refs`,
          message: `exposure references unregistered fact '${String(ref)}'`,
          severity: 'error',
        });
      }
    }
  });

  if (input.assertions && input.assertions.length > 0) {
    const edges = projectKnowsFactEdges({ facts, exposures: validExposures });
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
    let allItemEventsValid = true;
    input.itemEvents.forEach((ev, idx) => {
      const shape = validateItemEvent(ev);
      if (!shape.valid) allItemEventsValid = false;
      for (const i of shape.issues) {
        issues.push({ ...i, path: i.path ? `itemEvents[${idx}].${i.path}` : `itemEvents[${idx}]` });
      }
    });
    if (allItemEventsValid) {
      issues.push(...checkInventoryConsistency(input.itemEvents).issues);
    }
  }

  for (const d of validDeltas) {
    if (d.entity_type === 'dialogue' && d.op === 'ADD' && d.payload && validateDialogueDef(d.payload).valid) {
      const tbRes = await checkDialogueTbCost(d.payload as unknown as DialogueDef, {
        assist: input.timeProseAssist,
      });
      for (const i of tbRes.issues) {
        issues.push({ ...i, path: `dialogue:${d.entity_slug}.${i.path}` });
      }
      const tiers = input.characterTiers;
      if (tiers) {
        const rd = checkRelationshipDeltaTargets(d.payload as unknown as DialogueDef, (s) => tiers[s]);
        for (const i of rd.issues) issues.push({ ...i, path: `dialogue:${d.entity_slug}.${i.path}` });
      }
    }
  }

  if (input.checkEdgesAndReachability) {
    const projectedEdges = projectPlanEntityEdges(validDeltas);
    const mergedTargets: Record<string, Set<string>> = {};
    for (const [k, s] of Object.entries(input.knownTargets ?? {})) {
      mergedTargets[k] = new Set(s);
    }
    const ensureSet = (t: string) => (mergedTargets[t] ??= new Set<string>());
    for (const d of validDeltas) {
      if (d.op === 'ADD') {
        ensureSet(d.entity_type).add(d.entity_slug);
      } else if (d.op === 'DELETE') {
        ensureSet(d.entity_type).delete(d.entity_slug);
      }
    }
    for (const e of projectedEdges) {
      if (e.from_type === 'dialogue' && e.edge_kind === 'has_node' && e.to_type === 'dialogue_node') {
        ensureSet('dialogue_node').add(e.to_slug);
      }
    }

    issues.push(
      ...checkTier3AntiJoins({
        edges: projectedEdges,
        knownTargets: mergedTargets,
        strictFlags: input.strictFlags,
      }).issues,
    );
    issues.push(...checkGraphReachability({ edges: projectedEdges, entryScenes: input.entryScenes }).issues);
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
