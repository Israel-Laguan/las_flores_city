// api/runtime/src/effects/relationship-delta.ts
// SC-811: apply scene/dialogue-emitted relationship deltas. Only NAMED characters with an
// existing relationship row are written; deltas to cameos, mobs, unknown characters or
// characters with no relationship row are DROPPED (returned, never stored). Deltas are rounded to
// integers (axes are SMALLINT) and the sum is clamped. Pass a transaction-bound store: rows are all
// computed before any `put`, so a failing write rolls the whole delta back with the transaction.

import {
  RELATIONSHIP_AXES,
  RELATIONSHIP_AXIS_RANGES,
  type ContentTier,
  type DialogueEffects,
} from '@las-flores/api-contracts';
import type { Relationship, RelationshipStore } from './ports.js';

export interface RelationshipDeltaResult {
  /** Character slugs whose relationship row was updated. */
  applied: string[];
  /** Character slugs whose delta was dropped. */
  dropped: string[];
}

export async function applyRelationshipDeltas(
  store: RelationshipStore,
  gameId: string,
  delta: DialogueEffects['relationship_delta'],
  tierOf: (characterSlug: string) => ContentTier | undefined,
): Promise<RelationshipDeltaResult> {
  const result: RelationshipDeltaResult = { applied: [], dropped: [] };
  const entries = Object.entries(delta ?? {});
  if (entries.length === 0) return result;
  const rows = new Map((await store.listForGame(gameId)).map((r) => [r.characterId, r]));
  const updates: Relationship[] = [];
  for (const [slug, axes] of entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const row = rows.get(slug);
    if (tierOf(slug) !== 'named' || !row) {
      result.dropped.push(slug);
      continue;
    }
    const next = { ...row };
    for (const axis of RELATIONSHIP_AXES) {
      const d = axes[axis];
      if (d === undefined) continue;
      const { min, max } = RELATIONSHIP_AXIS_RANGES[axis];
      next[axis] = Math.min(max, Math.max(min, Math.round(row[axis] + d)));
    }
    updates.push(next);
    result.applied.push(slug);
  }
  for (const next of updates) await store.put(next);
  return result;
}
