// api/planning/src/intake/scene-shaped-intake.ts
// SC-601: Expand a single scene-shaped proposal into ordered PlanDeltas.

import type { PlanDelta, PlanEntityType, SceneShapedProposal } from '@las-flores/api-contracts';

function slugOf(obj: Record<string, unknown>, key: 'slug' | 'fact_id' = 'slug'): string {
  const val = obj[key];
  return typeof val === 'string' ? val : '';
}

/**
 * Expands one SceneShapedProposal into ordered PlanDeltas in dependency order:
 * flag -> fact -> dialogue -> scene_def -> scene_overlay.
 */
export function expandSceneShapedProposal(proposal: SceneShapedProposal): PlanDelta[] {
  const deltas: PlanDelta[] = [];
  const push = (entity_type: PlanEntityType, entity_slug: string, payload: Record<string, unknown>) => {
    deltas.push({ entity_type, entity_slug, op: 'ADD', payload, position: deltas.length });
  };

  for (const f of proposal.flags ?? []) push('flag', slugOf(f), f);
  for (const fact of proposal.facts ?? []) push('fact', slugOf(fact, 'fact_id'), fact);
  for (const d of proposal.dialogues ?? []) push('dialogue', slugOf(d), d);
  push('scene_def', slugOf(proposal.scene), proposal.scene);
  for (const o of proposal.overlays ?? []) push('scene_overlay', slugOf(o), o);

  return deltas;
}
