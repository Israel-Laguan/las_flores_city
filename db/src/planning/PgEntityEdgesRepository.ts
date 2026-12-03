// SC-E7: Postgres-backed repository for planning.entity_edges, Tier-3 anti-joins,
// recursive-CTE graph reachability, and pg_trgm alias hints.

import { queryOLTP } from '@las-flores/infra';
import type { AliasHint, EntityEdgeRow } from '@las-flores/api-contracts';
import type { QueryFn } from '../queryFn.js';

export interface FlagAntiJoinRow {
  readonly flag_slug: string;
  readonly kind: 'read_without_writer' | 'written_never_read';
}

export interface DanglingTargetRow {
  readonly from_type: string;
  readonly from_slug: string;
  readonly edge_kind: string;
  readonly to_type: string;
  readonly to_slug: string;
}

export interface ReachableNodeRow {
  readonly node_type: string;
  readonly node_slug: string;
  readonly min_depth: number;
}

export type AliasTargetType = 'character' | 'location' | 'flag' | 'scene_def';

export class PgEntityEdgesRepository {
  constructor(private readonly query: QueryFn = queryOLTP) {}

  /** Replaces all projected edges originating from `(fromType, fromSlug)`. */
  async replaceEdgesForSource(
    fromType: string,
    fromSlug: string,
    edges: readonly EntityEdgeRow[],
  ): Promise<number> {
    await this.query(
      'DELETE FROM planning.entity_edges WHERE from_type = $1 AND from_slug = $2',
      [fromType, fromSlug],
    );
    if (edges.length === 0) return 0;

    const fromTypes = edges.map((e) => e.from_type);
    const fromSlugs = edges.map((e) => e.from_slug);
    const edgeKinds = edges.map((e) => e.edge_kind);
    const toTypes = edges.map((e) => e.to_type);
    const toSlugs = edges.map((e) => e.to_slug);
    const attrsList = edges.map((e) => JSON.stringify(e.attrs ?? {}));

    const { rows } = await this.query(
      `WITH inserted_rows AS (
         INSERT INTO planning.entity_edges (from_type, from_slug, edge_kind, to_type, to_slug, attrs)
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::jsonb[])
         ON CONFLICT (from_type, from_slug, edge_kind, to_type, to_slug, attrs) DO NOTHING
         RETURNING 1
       )
       SELECT count(*)::int AS inserted FROM inserted_rows`,
      [fromTypes, fromSlugs, edgeKinds, toTypes, toSlugs, attrsList],
    );
    return (rows[0] as { inserted: number } | undefined)?.inserted ?? 0;
  }

  async listFrom(fromType: string, fromSlug: string): Promise<EntityEdgeRow[]> {
    const { rows } = await this.query(
      `SELECT from_type, from_slug, edge_kind, to_type, to_slug, attrs
       FROM planning.entity_edges
       WHERE from_type = $1 AND from_slug = $2
       ORDER BY edge_kind, to_type, to_slug`,
      [fromType, fromSlug],
    );
    return rows as EntityEdgeRow[];
  }

  async listTo(toType: string, toSlug: string): Promise<EntityEdgeRow[]> {
    const { rows } = await this.query(
      `SELECT from_type, from_slug, edge_kind, to_type, to_slug, attrs
       FROM planning.entity_edges
       WHERE to_type = $1 AND to_slug = $2
       ORDER BY edge_kind, from_type, from_slug`,
      [toType, toSlug],
    );
    return rows as EntityEdgeRow[];
  }

  /** Tier-3 SQL anti-join: finds flags read without a writer or written without a reader. */
  async findUnreadOrUnwrittenFlags(): Promise<FlagAntiJoinRow[]> {
    const { rows } = await this.query(
      `WITH readers AS (
         SELECT DISTINCT to_slug AS flag_slug
         FROM planning.entity_edges
         WHERE to_type = 'flag' AND edge_kind = 'requires_flag'
       ),
       writers AS (
         SELECT DISTINCT to_slug AS flag_slug
         FROM planning.entity_edges
         WHERE to_type = 'flag' AND edge_kind IN ('sets_flag', 'clears_flag')
       )
       SELECT r.flag_slug, 'read_without_writer'::text AS kind
       FROM readers r
       LEFT JOIN writers w ON w.flag_slug = r.flag_slug
       WHERE w.flag_slug IS NULL
       UNION ALL
       SELECT w.flag_slug, 'written_never_read'::text AS kind
       FROM writers w
       LEFT JOIN readers r ON r.flag_slug = w.flag_slug
       WHERE r.flag_slug IS NULL
       ORDER BY kind, flag_slug`,
    );
    return rows as FlagAntiJoinRow[];
  }

  /** Tier-3 SQL anti-join: finds edges targeting missing/retired scene_defs, characters, locations, or flags. */
  async findDanglingTargets(): Promise<DanglingTargetRow[]> {
    const { rows } = await this.query(
      `SELECT e.from_type, e.from_slug, e.edge_kind, e.to_type, e.to_slug
       FROM planning.entity_edges e
       LEFT JOIN planning.scene_defs sd
         ON e.to_type = 'scene_def' AND sd.slug = e.to_slug AND sd.retired_at IS NULL
       LEFT JOIN planning.characters ch
         ON e.to_type = 'character' AND ch.slug = e.to_slug AND ch.retired_at IS NULL
       LEFT JOIN planning.locations loc
         ON e.to_type = 'location' AND (loc.slug = e.to_slug OR loc.content_id::text = e.to_slug) AND loc.retired_at IS NULL
       LEFT JOIN planning.flag_definitions fd
         ON e.to_type = 'flag' AND fd.slug = e.to_slug AND fd.retired_at IS NULL
       WHERE (e.to_type = 'scene_def' AND sd.slug IS NULL)
          OR (e.to_type = 'character' AND ch.slug IS NULL)
          OR (e.to_type = 'location' AND loc.slug IS NULL)
          OR (e.to_type = 'flag' AND fd.slug IS NULL)
       ORDER BY e.from_type, e.from_slug, e.edge_kind, e.to_slug`,
    );
    return rows as DanglingTargetRow[];
  }

  /** Recursive-CTE graph reachability from `(startType, startSlug)` with cycle protection and depth cap. */
  async findReachableFrom(
    startType: string,
    startSlug: string,
    maxDepth = 32,
  ): Promise<ReachableNodeRow[]> {
    const { rows } = await this.query(
      `WITH RECURSIVE walk AS (
         SELECT
           to_type AS node_type,
           to_slug AS node_slug,
           1 AS depth,
           ARRAY[from_type || ':' || from_slug, to_type || ':' || to_slug] AS path
         FROM planning.entity_edges
         WHERE from_type = $1 AND from_slug = $2
         UNION ALL
         SELECT
           e.to_type,
           e.to_slug,
           w.depth + 1,
           w.path || (e.to_type || ':' || e.to_slug)
         FROM walk w
         JOIN planning.entity_edges e
           ON e.from_type = w.node_type AND e.from_slug = w.node_slug
         WHERE w.depth < $3
           AND NOT ((e.to_type || ':' || e.to_slug) = ANY(w.path))
       )
       SELECT node_type, node_slug, MIN(depth)::int AS min_depth
       FROM walk
       GROUP BY node_type, node_slug
       ORDER BY min_depth ASC, node_type ASC, node_slug ASC`,
      [startType, startSlug, maxDepth],
    );
    return rows as ReachableNodeRow[];
  }

  /** Fuzzy alias hints via pg_trgm `similarity()` on active canon planning tables. */
  async suggestAliasHints(
    entityType: AliasTargetType,
    queryText: string,
    limit = 5,
    minSimilarity = 0.2,
  ): Promise<AliasHint[]> {
    const q = queryText.trim();
    if (!q) return [];

    let sql: string;
    if (entityType === 'character') {
      sql = `SELECT 'character'::text AS entity_type, slug, name,
                    GREATEST(similarity(slug, $1), similarity(name, $1))::float8 AS similarity
             FROM planning.characters
             WHERE retired_at IS NULL
               AND GREATEST(similarity(slug, $1), similarity(name, $1)) >= $2
             ORDER BY similarity DESC, slug ASC
             LIMIT $3`;
    } else if (entityType === 'location') {
      sql = `SELECT 'location'::text AS entity_type, slug, name,
                    GREATEST(similarity(slug, $1), similarity(name, $1))::float8 AS similarity
             FROM planning.locations
             WHERE retired_at IS NULL
               AND GREATEST(similarity(slug, $1), similarity(name, $1)) >= $2
             ORDER BY similarity DESC, slug ASC
             LIMIT $3`;
    } else if (entityType === 'flag') {
      sql = `SELECT 'flag'::text AS entity_type, slug, NULL::text AS name,
                    similarity(slug, $1)::float8 AS similarity
             FROM planning.flag_definitions
             WHERE retired_at IS NULL
               AND similarity(slug, $1) >= $2
             ORDER BY similarity DESC, slug ASC
             LIMIT $3`;
    } else {
      sql = `SELECT 'scene_def'::text AS entity_type, slug, NULL::text AS name,
                    similarity(slug, $1)::float8 AS similarity
             FROM planning.scene_defs
             WHERE retired_at IS NULL
               AND similarity(slug, $1) >= $2
             ORDER BY similarity DESC, slug ASC
             LIMIT $3`;
    }

    const { rows } = await this.query(sql, [q, minSimilarity, limit]);
    return rows as AliasHint[];
  }
}
