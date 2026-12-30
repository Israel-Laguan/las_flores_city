// SC-811 / SC-901: apply dialogue-emitted relationship effects. A character's first effect creates the row. With a
// tier resolver, effects on cameos, mobs and unknown characters are DROPPED (returned, never stored); without one the
// published dialogue is trusted (planning checks targets before publish). Deltas are rounded to integers (axes are
// SMALLINT) and the sum is clamped. Pass a transaction-bound store: rows are all computed before any `put`, so a
// failing write rolls the whole effect back with the transaction.

import {
  RELATIONSHIP_AXES,
  RELATIONSHIP_AXIS_RANGES,
  RELATIONSHIP_METERS,
  RELATIONSHIP_METER_RANGES,
  derivePosture,
  type ContentTier,
  type DialogueEffects,
  type RelationshipMeter,
  type RelationshipSnapshot,
} from '@las-flores/api-contracts';
import type { Relationship, RelationshipStore } from './ports.js';

export interface RelationshipDeltaResult {
  /** Character slugs whose relationship row was written. */
  applied: string[];
  /** Character slugs whose effect was dropped. */
  dropped: string[];
}

export interface RelationshipEffectOptions {
  set?: DialogueEffects['relationship_set'];
  tierOf?: (characterSlug: string) => ContentTier | undefined;
  /** Game day, recorded as the last encounter. */
  day?: number;
}

const stranger = (gameId: string, characterId: string): Relationship => ({
  gameId, characterId, trust: 0, familiarity: 0, alignment: 0, tension: 0, debt: 0, visibility: 0,
  status: 'STRANGER', posture: null, dailyVibe: null, memory: [], flags: {}, lastEncounterDay: null, lastDecayDay: null,
});

// shortcut: meters and numeric memory live in the flags JSONB (like flags.hangout), add columns when SQL must filter on them
export const metersOf = (r: Relationship): Partial<Record<RelationshipMeter, number>> =>
  (r.flags.meters as Partial<Record<RelationshipMeter, number>> | undefined) ?? {};

/** The relationship as dialogue gates see it. */
export function relationshipSnapshot(r: Relationship): RelationshipSnapshot {
  return { ...r, posture: r.posture ?? derivePosture(r), meters: metersOf(r) };
}

const add = (current: number, delta: number, { min, max }: { min: number; max: number }): number =>
  Math.min(max, Math.max(min, Math.round(current + delta)));

export async function applyRelationshipDeltas(
  store: RelationshipStore,
  gameId: string,
  delta: DialogueEffects['relationship_delta'],
  { set, tierOf, day }: RelationshipEffectOptions = {},
): Promise<RelationshipDeltaResult> {
  const result: RelationshipDeltaResult = { applied: [], dropped: [] };
  const deltas = new Map(Object.entries(delta ?? {}));
  const sets = new Map(Object.entries(set ?? {}));
  const slugs = [...new Set([...deltas.keys(), ...sets.keys()])].sort();
  if (slugs.length === 0) return result;
  const rows = new Map((await store.listForGame(gameId)).map((r) => [r.characterId, r]));
  const updates: Relationship[] = [];
  for (const slug of slugs) {
    if (tierOf && tierOf(slug) !== 'named') {
      result.dropped.push(slug);
      continue;
    }
    const row = rows.get(slug) ?? stranger(gameId, slug);
    const next = { ...row, flags: { ...row.flags }, lastEncounterDay: day ?? row.lastEncounterDay };
    const changes = deltas.get(slug) ?? {};
    for (const axis of RELATIONSHIP_AXES) {
      const d = changes[axis];
      if (d !== undefined) next[axis] = add(row[axis], d, RELATIONSHIP_AXIS_RANGES[axis]);
    }
    const meters = { ...metersOf(row) };
    for (const meter of RELATIONSHIP_METERS) {
      const d = changes[meter];
      if (d !== undefined) meters[meter] = add(meters[meter] ?? 0, d, RELATIONSHIP_METER_RANGES[meter]);
    }
    if (Object.keys(meters).length > 0) next.flags.meters = meters;
    const overwrite = sets.get(slug);
    if (overwrite?.status !== undefined) next.status = overwrite.status;
    Object.assign(next.flags, overwrite?.flags);
    if (overwrite?.memory) next.flags.memory = { ...(row.flags.memory as object | undefined), ...overwrite.memory };
    updates.push(next);
    result.applied.push(slug);
  }
  for (const next of updates) await store.put(next);
  return result;
}
