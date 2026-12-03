// api/planning/src/plan/merge-delta.ts
// SC-S3 / SC-702 / SC-1002: Array-aware MODIFY delta merge & in-memory overlay view.

import type { PlanDelta, PlanEntityType } from '@las-flores/api-contracts';

export function deltaKey(entityType: PlanEntityType, entitySlug: string): string {
  return `${entityType}:${entitySlug}`;
}

function itemKey(item: unknown): unknown {
  if (typeof item === 'object' && item !== null) {
    const rec = item as Record<string, unknown>;
    if (typeof rec.slot_id === 'string' && typeof rec.line_id === 'string') {
      return `${rec.slot_id}.${rec.line_id}`;
    }
    if (typeof rec.line_id === 'string') return rec.line_id;
    if (typeof rec.id === 'string') return rec.id;
    if (typeof rec.slot_id === 'string') return rec.slot_id;
  }
  return item;
}

function isArrayPatch(v: unknown): v is { $add?: unknown[]; $remove?: unknown[] } {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const rec = v as Record<string, unknown>;
  const keys = Object.keys(rec);
  if (keys.length === 0 || !keys.every((k) => k === '$add' || k === '$remove')) return false;
  if (rec.$add !== undefined && !Array.isArray(rec.$add)) return false;
  if (rec.$remove !== undefined && !Array.isArray(rec.$remove)) return false;
  return true;
}

function mergeArrayField(baseArr: unknown[], patch: { $add?: unknown[]; $remove?: unknown[] }): unknown[] {
  const removeKeys = new Set((patch.$remove ?? []).map(itemKey));
  const kept = baseArr.filter((el) => !removeKeys.has(itemKey(el)));
  const existingKeys = new Set(kept.map(itemKey));
  for (const added of patch.$add ?? []) {
    const k = itemKey(added);
    if (!existingKeys.has(k)) {
      kept.push(added);
      existingKeys.add(k);
    }
  }
  return kept;
}

/** Applies a MODIFY patch onto a base object with array-aware $add/$remove support. */
export function applyModifyPatch(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (isArrayPatch(v)) {
      if (out[k] !== undefined && !Array.isArray(out[k])) {
        throw new Error(`Cannot apply array patch to non-array field '${k}'`);
      }
      out[k] = mergeArrayField(Array.isArray(out[k]) ? (out[k] as unknown[]) : [], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** Computes an in-memory overlay map (entity_type:entity_slug -> payload) without mutating canon. */
export function applyPlanDeltas(
  canon: ReadonlyMap<string, Record<string, unknown>>,
  deltas: readonly PlanDelta[],
): Map<string, Record<string, unknown>> {
  const view = new Map<string, Record<string, unknown>>(canon);
  const ordered = [...deltas].sort((a, b) => a.position - b.position);
  for (const d of ordered) {
    const key = deltaKey(d.entity_type, d.entity_slug);
    if (d.op === 'DELETE') {
      view.delete(key);
    } else if (d.op === 'ADD' && d.payload) {
      view.set(key, { ...d.payload });
    } else if (d.op === 'MODIFY' && d.payload) {
      const prev = view.get(key);
      if (!prev) {
        throw new Error(`Cannot MODIFY missing entity '${key}'`);
      }
      view.set(key, applyModifyPatch(prev, d.payload));
    }
  }
  return view;
}
