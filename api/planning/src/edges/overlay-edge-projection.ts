// api/planning/src/edges/overlay-edge-projection.ts
// SC-E7: Projects SceneOverlay definitions into EntityEdgeRow entries.

import {
  entityEdgeKey,
  extractFlagSlugs,
  isConditionExpr,
  type EntityEdgeRow,
  type SceneOverlay,
} from '@las-flores/api-contracts';

/**
 * Projects a SceneOverlay into its structural and flag-gating EntityEdgeRow entries:
 * - `overlays_scene` -> `scene_def` (`base_scene_slug`)
 * - `requires_flag` -> `flag` (from `availability`)
 * - `references_dialogue` -> `dialogue` (`add_dialogue_refs`)
 * - `references_item` -> `item` (`add_items`)
 * - `uses_activity` -> `activity_def` (`set_slot_activity` with a non-null slug, or `add_role_slot` with `activity_slug`)
 * - `casts_character` -> `character` (`add_role_slot` / `cast_slot` with non-null `cast`)
 */
export function projectSceneOverlayEdges(overlay: SceneOverlay): EntityEdgeRow[] {
  const edges: EntityEdgeRow[] = [];
  const seen = new Set<string>();

  const push = (edge: EntityEdgeRow) => {
    const key = entityEdgeKey(edge);
    if (seen.has(key)) return;
    seen.add(key);
    edges.push(edge);
  };

  push({
    from_type: 'scene_overlay',
    from_slug: overlay.slug,
    edge_kind: 'overlays_scene',
    to_type: 'scene_def',
    to_slug: overlay.base_scene_slug,
    attrs: { priority: overlay.priority },
  });

  if (isConditionExpr(overlay.availability)) {
    for (const flagSlug of extractFlagSlugs(overlay.availability)) {
      push({
        from_type: 'scene_overlay',
        from_slug: overlay.slug,
        edge_kind: 'requires_flag',
        to_type: 'flag',
        to_slug: flagSlug,
        attrs: {},
      });
    }
  }

  for (const op of overlay.ops) {
    if (op.op === 'add_dialogue_refs') {
      for (const ref of op.refs) {
        push({
          from_type: 'scene_overlay',
          from_slug: overlay.slug,
          edge_kind: 'references_dialogue',
          to_type: 'dialogue',
          to_slug: ref,
          attrs: {},
        });
      }
    } else if (op.op === 'add_items') {
      for (const item of op.items) {
        push({
          from_type: 'scene_overlay',
          from_slug: overlay.slug,
          edge_kind: 'references_item',
          to_type: 'item',
          to_slug: item,
          attrs: {},
        });
      }
    } else if (op.op === 'add_role_slot') {
      if (op.slot.activity_slug !== undefined) {
        push({
          from_type: 'scene_overlay',
          from_slug: overlay.slug,
          edge_kind: 'uses_activity',
          to_type: 'activity_def',
          to_slug: op.slot.activity_slug,
          attrs: { slot_id: op.slot.slot_id },
        });
      }
      if (op.slot.cast !== null) push({
        from_type: 'scene_overlay',
        from_slug: overlay.slug,
        edge_kind: 'casts_character',
        to_type: 'character',
        to_slug: op.slot.cast,
        attrs: { slot_id: op.slot.slot_id },
      });
    } else if (op.op === 'set_slot_activity' && op.activity_slug !== null) {
      push({
        from_type: 'scene_overlay',
        from_slug: overlay.slug,
        edge_kind: 'uses_activity',
        to_type: 'activity_def',
        to_slug: op.activity_slug,
        attrs: { slot_id: op.slot_id },
      });
    } else if (op.op === 'cast_slot' && op.cast !== null) {
      push({
        from_type: 'scene_overlay',
        from_slug: overlay.slug,
        edge_kind: 'casts_character',
        to_type: 'character',
        to_slug: op.cast,
        attrs: { slot_id: op.slot_id },
      });
    }
  }

  return edges;
}
