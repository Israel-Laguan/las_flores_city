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
] as const;

export type EntityEdgeKind = (typeof ENTITY_EDGE_KINDS)[number];

export interface EntityEdgeRow<TAttrs extends Record<string, unknown> = Record<string, unknown>> {
  readonly from_type: EntityType | string;
  readonly from_slug: string;
  readonly edge_kind: EntityEdgeKind | string;
  readonly to_type: EntityType | string;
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

/** Deterministic canonical key for deduplicating EntityEdgeRow entries. */
export function entityEdgeKey(edge: Pick<EntityEdgeRow, 'from_type' | 'from_slug' | 'edge_kind' | 'to_type' | 'to_slug' | 'attrs'>): string {
  const sortedAttrs = Object.keys(edge.attrs ?? {})
    .sort()
    .reduce<Record<string, unknown>>((acc, k) => {
      if (edge.attrs[k] !== undefined) acc[k] = edge.attrs[k];
      return acc;
    }, {});
  return `${edge.from_type}:${edge.from_slug}|${edge.edge_kind}|${edge.to_type}:${edge.to_slug}|${JSON.stringify(sortedAttrs)}`;
}

/** Validates basic structural shape of an EntityEdgeRow. */
export function isValidEntityEdgeRow(raw: unknown): raw is EntityEdgeRow {
  if (!isPlainObject(raw)) return false;
  return (
    typeof raw.from_type === 'string' &&
    raw.from_type.length > 0 &&
    typeof raw.from_slug === 'string' &&
    raw.from_slug.length > 0 &&
    typeof raw.edge_kind === 'string' &&
    raw.edge_kind.length > 0 &&
    typeof raw.to_type === 'string' &&
    raw.to_type.length > 0 &&
    typeof raw.to_slug === 'string' &&
    raw.to_slug.length > 0 &&
    isPlainObject(raw.attrs)
  );
}
