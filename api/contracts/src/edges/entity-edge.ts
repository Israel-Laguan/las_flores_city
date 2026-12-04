// api/contracts/src/edges/entity-edge.ts
// SC-E7: Unified entity_edges contract for planning graph projections, anti-joins, reachability, and pg_trgm alias hints.

export const ENTITY_TYPES = [
  'scene_def',
  'scene_overlay',
  'dialogue',
  'dialogue_node',
  'choice',
  'flag',
  'character',
  'location',
  'item',
  'fact',
  // SC-E8
  'look',
  'activity_def',
  'mob_pool',
] as const;

export type EntityType = (typeof ENTITY_TYPES)[number];

export const ENTITY_EDGE_KINDS = [
  'requires_flag',
  'sets_flag',
  'clears_flag',
  'knows_fact',
  'has_item',
  'at_location',
  'casts_character',
  'references_dialogue',
  'references_item',
  'overlays_scene',
  'has_node',
  'starts_at',
  'transitions_to',
  'speaks_in',
  // SC-E8
  'character_uses_pool',
  'uses_activity',
  'has_look',
] as const;

export type EntityEdgeKind = (typeof ENTITY_EDGE_KINDS)[number];

export interface EntityEdgeRow<TAttrs extends Record<string, unknown> = Record<string, unknown>> {
  readonly from_type: EntityType;
  readonly from_slug: string;
  readonly edge_kind: EntityEdgeKind;
  readonly to_type: EntityType;
  readonly to_slug: string;
  readonly attrs: TAttrs;
}

export interface AliasHint {
  readonly entity_type: 'character' | 'location' | 'flag' | 'scene_def';
  readonly slug: string;
  readonly name: string | null;
  readonly similarity: number;
}

const ENTITY_TYPE_SET: ReadonlySet<string> = new Set(ENTITY_TYPES);
const EDGE_KIND_SET: ReadonlySet<string> = new Set(ENTITY_EDGE_KINDS);

export function isKnownEntityType(v: unknown): v is EntityType {
  return typeof v === 'string' && ENTITY_TYPE_SET.has(v);
}

export function isKnownEdgeKind(v: unknown): v is EntityEdgeKind {
  return typeof v === 'string' && EDGE_KIND_SET.has(v);
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function canonicalizeValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonicalizeValue);
  if (!isPlainObject(v)) return v;
  const sorted = Object.create(null) as Record<string, unknown>;
  for (const k of Object.keys(v).sort()) {
    if (v[k] !== undefined) sorted[k] = canonicalizeValue(v[k]);
  }
  return sorted;
}

/** Deterministic, injective canonical key for deduplicating EntityEdgeRow entries. */
export function entityEdgeKey(
  edge: Pick<EntityEdgeRow, 'from_type' | 'from_slug' | 'edge_kind' | 'to_type' | 'to_slug' | 'attrs'>,
): string {
  return JSON.stringify([
    edge.from_type,
    edge.from_slug,
    edge.edge_kind,
    edge.to_type,
    edge.to_slug,
    canonicalizeValue(edge.attrs ?? {}),
  ]);
}

/** Validates basic structural shape and known type/kind literals of an EntityEdgeRow. */
export function isValidEntityEdgeRow(raw: unknown): raw is EntityEdgeRow {
  if (!isPlainObject(raw)) return false;
  return (
    isKnownEntityType(raw.from_type) &&
    typeof raw.from_slug === 'string' &&
    raw.from_slug.length > 0 &&
    isKnownEdgeKind(raw.edge_kind) &&
    isKnownEntityType(raw.to_type) &&
    typeof raw.to_slug === 'string' &&
    raw.to_slug.length > 0 &&
    isPlainObject(raw.attrs)
  );
}
