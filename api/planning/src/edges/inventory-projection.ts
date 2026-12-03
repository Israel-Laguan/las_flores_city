// api/planning/src/edges/inventory-projection.ts
// SC-1004: Per-character has_item edge projection (per SC-S9 spike verdict).

import type { HasItemEdgeRow, ItemEvent, ItemPossessionState } from '@las-flores/api-contracts';

const OP_TO_STATE: Partial<Record<ItemEvent['op'], ItemPossessionState>> = {
  acquire: 'acquired',
  consume: 'consumed',
  lose: 'lost',
  retire: 'retired',
};

/**
 * Projects ordered ItemEvents into latest-state `has_item` edge rows.
 * `give` transfers possession from `character_id` (retired) to `recipient_id` (acquired).
 */
export function projectHasItemEdges(events: readonly ItemEvent[]): HasItemEdgeRow[] {
  const latest = new Map<string, HasItemEdgeRow>();

  const setEdge = (
    character_id: string,
    item_id: string,
    state: ItemPossessionState,
    source_scene: string,
    story_beat?: string,
  ) => {
    latest.set(`${character_id}|${item_id}`, {
      from_type: 'character',
      from_slug: character_id,
      edge_kind: 'has_item',
      to_type: 'item',
      to_slug: item_id,
      attrs: {
        state,
        source_scene,
        ...(story_beat !== undefined ? { story_beat } : {}),
      },
    });
  };

  for (const ev of events) {
    if (ev.op === 'give') {
      if (!ev.recipient_id) {
        throw new Error(`give event for '${ev.item_id}' by '${ev.character_id}' requires recipient_id`);
      }
      setEdge(ev.character_id, ev.item_id, 'retired', ev.source_scene, ev.story_beat);
      setEdge(ev.recipient_id, ev.item_id, 'acquired', ev.source_scene, ev.story_beat);
      continue;
    }
    const nextState = OP_TO_STATE[ev.op];
    if (nextState) {
      setEdge(ev.character_id, ev.item_id, nextState, ev.source_scene, ev.story_beat);
    }
  }

  return [...latest.values()];
}
