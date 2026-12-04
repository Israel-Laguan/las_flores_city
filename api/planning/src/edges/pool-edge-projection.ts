// api/planning/src/edges/pool-edge-projection.ts
// SC-805: projects mob pools into entity edges. Characters reach a pool via
// `character_uses_pool`; the pool owns its looks via `has_look`. No per-character asset rows.

import { entityEdgeKey, type EntityEdgeRow, type MobPool } from '@las-flores/api-contracts';

export interface CharacterPoolAssignment {
  character_slug: string;
  pool_slug: string;
}

/**
 * `character_uses_pool` edges (deduped, input order) and `has_look` edges for each pool's looks.
 * @throws if one character is assigned to two different pools (coverage models one pool per character).
 */
export function projectMobPoolEdges(
  pools: ReadonlyArray<MobPool>,
  assignments: ReadonlyArray<CharacterPoolAssignment>,
): EntityEdgeRow[] {
  const edges: EntityEdgeRow[] = [];
  const seen = new Set<string>();
  const push = (e: EntityEdgeRow) => {
    const k = entityEdgeKey(e);
    if (!seen.has(k)) {
      seen.add(k);
      edges.push(e);
    }
  };
  for (const pool of pools) {
    for (const look of pool.looks) {
      push({ from_type: 'mob_pool', from_slug: pool.slug, edge_kind: 'has_look', to_type: 'look', to_slug: `${pool.slug}/${look}`, attrs: {} });
    }
  }
  const poolOf = new Map<string, string>();
  for (const a of assignments) {
    const prev = poolOf.get(a.character_slug);
    if (prev !== undefined && prev !== a.pool_slug) {
      throw new Error(`character '${a.character_slug}' is assigned to multiple mob pools ('${prev}', '${a.pool_slug}')`);
    }
    poolOf.set(a.character_slug, a.pool_slug);
    push({ from_type: 'character', from_slug: a.character_slug, edge_kind: 'character_uses_pool', to_type: 'mob_pool', to_slug: a.pool_slug, attrs: {} });
  }
  return edges;
}
