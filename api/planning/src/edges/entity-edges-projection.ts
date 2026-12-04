// api/planning/src/edges/entity-edges-projection.ts
// SC-E7: Unified EntityEdgeRow projection for SceneDef, DialogueDef, and PlanDelta[].

import {
  entityEdgeKey,
  extractFlagSlugs,
  isConditionExpr,
  validateDialogueDef,
  validateScene,
  validateSceneOverlay,
  type DialogueDef,
  type EntityEdgeRow,
  type PlanDelta,
  type SceneDef,
  type SceneOverlay,
} from '@las-flores/api-contracts';
import { projectSceneOverlayEdges } from './overlay-edge-projection.js';

function pushUnique(out: EntityEdgeRow[], seen: Set<string>, edge: EntityEdgeRow): void {
  const k = entityEdgeKey(edge);
  if (seen.has(k)) return;
  seen.add(k);
  out.push(edge);
}

/** Projects a SceneDef into structural + flag EntityEdgeRow entries. */
export function projectSceneDefEdges(scene: SceneDef): EntityEdgeRow[] {
  const edges: EntityEdgeRow[] = [];
  const seen = new Set<string>();

  if (scene.location) {
    pushUnique(edges, seen, {
      from_type: 'scene_def',
      from_slug: scene.slug,
      edge_kind: 'at_location',
      to_type: 'location',
      to_slug: scene.location,
      attrs: {},
    });
  }

  for (const slot of scene.role_slots) {
    if (slot.activity_slug !== undefined) {
      pushUnique(edges, seen, {
        from_type: 'scene_def',
        from_slug: scene.slug,
        edge_kind: 'uses_activity',
        to_type: 'activity_def',
        to_slug: slot.activity_slug,
        attrs: { slot_id: slot.slot_id },
      });
    }
    if (slot.cast !== null) {
      pushUnique(edges, seen, {
        from_type: 'scene_def',
        from_slug: scene.slug,
        edge_kind: 'casts_character',
        to_type: 'character',
        to_slug: slot.cast,
        attrs: { slot_id: slot.slot_id },
      });
    }
  }

  for (const ref of scene.dialogue_refs) {
    pushUnique(edges, seen, {
      from_type: 'scene_def',
      from_slug: scene.slug,
      edge_kind: 'references_dialogue',
      to_type: 'dialogue',
      to_slug: ref,
      attrs: {},
    });
  }

  for (const item of scene.items) {
    pushUnique(edges, seen, {
      from_type: 'scene_def',
      from_slug: scene.slug,
      edge_kind: 'references_item',
      to_type: 'item',
      to_slug: item,
      attrs: {},
    });
  }

  if (isConditionExpr(scene.availability)) {
    for (const flagSlug of extractFlagSlugs(scene.availability)) {
      pushUnique(edges, seen, {
        from_type: 'scene_def',
        from_slug: scene.slug,
        edge_kind: 'requires_flag',
        to_type: 'flag',
        to_slug: flagSlug,
        attrs: {},
      });
    }
  }

  return edges;
}

/** Projects a DialogueDef into node, transition, speaker, and flag EntityEdgeRow entries. */
export function projectDialogueDefEdges(dialogue: DialogueDef): EntityEdgeRow[] {
  const edges: EntityEdgeRow[] = [];
  const seen = new Set<string>();
  const nodeKey = (nodeId: string) => `${dialogue.slug}:${nodeId}`;

  pushUnique(edges, seen, {
    from_type: 'dialogue',
    from_slug: dialogue.slug,
    edge_kind: 'starts_at',
    to_type: 'dialogue_node',
    to_slug: nodeKey(dialogue.start_node_id),
    attrs: { node_id: dialogue.start_node_id },
  });

  for (const node of Object.values(dialogue.nodes)) {
    const nSlug = nodeKey(node.id);
    pushUnique(edges, seen, {
      from_type: 'dialogue',
      from_slug: dialogue.slug,
      edge_kind: 'has_node',
      to_type: 'dialogue_node',
      to_slug: nSlug,
      attrs: { node_id: node.id, type: node.type },
    });

    if (node.speaker_id) {
      pushUnique(edges, seen, {
        from_type: 'dialogue',
        from_slug: dialogue.slug,
        edge_kind: 'speaks_in',
        to_type: 'character',
        to_slug: node.speaker_id,
        attrs: { node_id: node.id },
      });
    }

    if (node.condition && isConditionExpr(node.condition)) {
      for (const flagSlug of extractFlagSlugs(node.condition)) {
        pushUnique(edges, seen, {
          from_type: 'dialogue_node',
          from_slug: nSlug,
          edge_kind: 'requires_flag',
          to_type: 'flag',
          to_slug: flagSlug,
          attrs: { dialogue_slug: dialogue.slug, node_id: node.id },
        });
      }
    }

    if (node.effects?.flag_set) {
      for (const [flagSlug, val] of Object.entries(node.effects.flag_set)) {
        pushUnique(edges, seen, {
          from_type: 'dialogue_node',
          from_slug: nSlug,
          edge_kind: val ? 'sets_flag' : 'clears_flag',
          to_type: 'flag',
          to_slug: flagSlug,
          attrs: { dialogue_slug: dialogue.slug, node_id: node.id, value: val },
        });
      }
    }

    for (const choice of node.choices ?? []) {
      pushUnique(edges, seen, {
        from_type: 'dialogue_node',
        from_slug: nSlug,
        edge_kind: 'transitions_to',
        to_type: 'dialogue_node',
        to_slug: nodeKey(choice.next_node_id),
        attrs: { dialogue_slug: dialogue.slug, choice_id: choice.id },
      });

      if (choice.condition && isConditionExpr(choice.condition)) {
        for (const flagSlug of extractFlagSlugs(choice.condition)) {
          pushUnique(edges, seen, {
            from_type: 'dialogue_node',
            from_slug: nSlug,
            edge_kind: 'requires_flag',
            to_type: 'flag',
            to_slug: flagSlug,
            attrs: { dialogue_slug: dialogue.slug, node_id: node.id, choice_id: choice.id },
          });
        }
      }

      if (choice.effects?.flag_set) {
        for (const [flagSlug, val] of Object.entries(choice.effects.flag_set)) {
          pushUnique(edges, seen, {
            from_type: 'dialogue_node',
            from_slug: nSlug,
            edge_kind: val ? 'sets_flag' : 'clears_flag',
            to_type: 'flag',
            to_slug: flagSlug,
            attrs: { dialogue_slug: dialogue.slug, node_id: node.id, choice_id: choice.id, value: val },
          });
        }
      }
    }
  }

  return edges;
}

/** Projects all valid ADD deltas (scene_def, scene_overlay, dialogue) into deduplicated EntityEdgeRow entries. */
export function projectPlanEntityEdges(deltas: readonly PlanDelta[]): EntityEdgeRow[] {
  const edges: EntityEdgeRow[] = [];
  const seen = new Set<string>();

  for (const d of deltas) {
    if (d.op !== 'ADD' || !d.payload) continue;
    if (typeof d.payload.slug === 'string' && d.payload.slug !== d.entity_slug) continue;
    let projected: EntityEdgeRow[] = [];
    if (d.entity_type === 'scene_def' && validateScene(d.payload).valid) {
      projected = projectSceneDefEdges(d.payload as unknown as SceneDef);
    } else if (d.entity_type === 'scene_overlay' && validateSceneOverlay(d.payload).valid) {
      projected = projectSceneOverlayEdges(d.payload as unknown as SceneOverlay);
    } else if (d.entity_type === 'dialogue' && validateDialogueDef(d.payload).valid) {
      projected = projectDialogueDefEdges(d.payload as unknown as DialogueDef);
    }
    for (const e of projected) pushUnique(edges, seen, e);
  }

  return edges;
}
