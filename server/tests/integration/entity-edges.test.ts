/**
 * SC-E7: Entity Edges & Graph Reachability Postgres integration tests.
 *
 * Collision avoidance: creates a private scratch database (random suffix, dropped in afterAll)
 * so nothing touches the shared `las_flores` schema.
 */
import { describe, test, expect, beforeAll, afterAll } from '@jest/globals';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import {
  DIALOGUE_SCHEMA_VERSION,
  createSceneDef,
  createSceneOverlay,
  flag,
  type DialogueDef,
} from '../../../api/contracts/src/index.js';
import {
  projectDialogueDefEdges,
  projectSceneDefEdges,
  projectSceneOverlayEdges,
} from '../../../api/planning/src/index.js';
import { runMigrations } from '../../../db/src/migrate.js';
import { PgEntityEdgesRepository } from '../../../db/src/planning/PgEntityEdgesRepository.js';

const ADMIN_URL = process.env.DATABASE_URL || 'postgresql://las_flores:las_flores_dev_password@localhost:5434/las_flores';
const MIGRATIONS = path.resolve(process.cwd(), '../db/migrations');
const suffix = randomBytes(4).toString('hex');
const OLTP_DB = `lf_edges_oltp_${suffix}`;
const urlFor = (db: string) => {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${db}`;
  return u.toString();
};

const sqlstate = async (run: () => Promise<unknown>): Promise<string | undefined> => {
  try {
    await run();
    return undefined;
  } catch (err) {
    return (err as { code?: string }).code;
  }
};

describe('SC-E7 Entity Edges & Graph Reachability (Postgres)', () => {
  let admin: pg.Client;
  let oltp: pg.Pool;
  let pl: pg.PoolClient;
  let rt: pg.PoolClient;
  let repo: PgEntityEdgesRepository;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${OLTP_DB}`);
    oltp = new pg.Pool({ connectionString: urlFor(OLTP_DB), max: 4 });
    oltp.on('error', () => undefined);
    await runMigrations('oltp', MIGRATIONS, { pool: oltp, env: {} });

    pl = await oltp.connect();
    await pl.query('SET ROLE planning');
    rt = await oltp.connect();
    await rt.query('SET ROLE runtime');
    repo = new PgEntityEdgesRepository((text, params) => pl.query(text, params));

    const hash = 'a'.repeat(64);
    await pl.query(
      `INSERT INTO planning.characters (slug, content_id, name, payload, content_hash)
       VALUES ('marcus', $1, 'Marcus Vance', '{}'::jsonb, $2)`,
      [randomUUID(), hash],
    );
    await pl.query(
      `INSERT INTO planning.locations (slug, kind, content_id, name, payload, content_hash)
       VALUES ('docks_alley', 'scene', $1, 'Docks Alley', '{}'::jsonb, $2)`,
      [randomUUID(), hash],
    );
    await pl.query(
      `INSERT INTO planning.flag_definitions (slug, meaning, semantics)
       VALUES ('prologue_done', 'Prologue finished', 'latching'),
              ('dead_flag', 'Never read', 'tracking')`,
    );
    await pl.query(
      `INSERT INTO planning.scene_defs (slug, schema_version, payload, content_hash)
       VALUES ('docks_intro', 1, '{"slug":"docks_intro"}'::jsonb, $1)`,
      [hash],
    );
  }, 60000);

  afterAll(async () => {
    rt?.release(true);
    pl?.release(true);
    await oltp?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${OLTP_DB} WITH (FORCE)`);
    await admin?.end();
  });

  test('planning role can write entity_edges while runtime role is denied (42501)', async () => {
    expect(await sqlstate(() => rt.query('SELECT 1 FROM planning.entity_edges'))).toBe('42501');
  });

  test('projects scene, overlay, and dialogue edges; detects anti-joins, recursive reachability, and pg_trgm hints', async () => {
    const scene = createSceneDef({
      id: randomUUID(),
      slug: 'docks_intro',
      title: 'Docks Intro',
      description: 'At the docks',
      location: 'docks_alley',
      dialogue_refs: ['dlg_docks'],
      role_slots: [{ slot_id: 'fixer', position: 'left', cast: 'marcus' }],
      availability: flag('missing_read_flag', true),
    });
    const overlay = createSceneOverlay({
      slug: 'ov_orphan_test',
      base_scene_slug: 'nonexistent_scene',
      ops: [{ op: 'cast_slot', slot_id: 'ghost', cast: 'ghost_char' }],
    });
    const dlg: DialogueDef = {
      schema_version: DIALOGUE_SCHEMA_VERSION,
      slug: 'dlg_docks',
      title: 'Docks',
      start_node_id: 'n1',
      nodes: {
        n1: {
          id: 'n1',
          type: 'character',
          speaker_id: 'marcus',
          text: 'Loop start',
          effects: { flag_set: { dead_flag: true } },
          choices: [{ id: 'c1', text: 'To n2', next_node_id: 'n2' }],
        },
        n2: {
          id: 'n2',
          type: 'narrator',
          text: 'Loop back',
          choices: [{ id: 'c2', text: 'Back to n1', next_node_id: 'n1' }],
        },
      },
    };

    await repo.replaceEdgesForSource('scene_def', 'docks_intro', projectSceneDefEdges(scene));
    await repo.replaceEdgesForSource('scene_overlay', 'ov_orphan_test', projectSceneOverlayEdges(overlay));
    const dlgEdges = projectDialogueDefEdges(dlg);
    await repo.replaceEdgesForSource('dialogue', 'dlg_docks', dlgEdges.filter((x) => x.from_type === 'dialogue'));
    const byNode = new Map<string, typeof dlgEdges>();
    for (const e of dlgEdges.filter((x) => x.from_type === 'dialogue_node')) {
      const list = byNode.get(e.from_slug);
      if (list) list.push(e);
      else byNode.set(e.from_slug, [e]);
    }
    for (const [nodeSlug, list] of byNode) {
      await repo.replaceEdgesForSource('dialogue_node', nodeSlug, list);
    }

    const antiFlags = await repo.findUnreadOrUnwrittenFlags();
    expect(antiFlags).toEqual([
      { flag_slug: 'missing_read_flag', kind: 'read_without_writer' },
      { flag_slug: 'dead_flag', kind: 'written_never_read' },
    ]);

    const dangling = await repo.findDanglingTargets();
    expect(dangling.some((d) => d.to_type === 'scene_def' && d.to_slug === 'nonexistent_scene')).toBe(true);
    expect(dangling.some((d) => d.to_type === 'character' && d.to_slug === 'ghost_char')).toBe(true);

    // Recursive CTE reachability from scene_def:docks_intro traverses dialogue & cyclic dialogue_node without looping
    const reachable = await repo.findReachableFrom('scene_def', 'docks_intro');
    expect(reachable.some((r) => r.node_type === 'dialogue' && r.node_slug === 'dlg_docks' && r.min_depth === 1)).toBe(true);
    expect(reachable.some((r) => r.node_type === 'dialogue_node' && r.node_slug === 'dlg_docks:n2')).toBe(true);

    // pg_trgm fuzzy alias hints
    const charHints = await repo.suggestAliasHints('character', 'marcs');
    expect(charHints[0]?.slug).toBe('marcus');
    const locHints = await repo.suggestAliasHints('location', 'docks_aly');
    expect(locHints[0]?.slug).toBe('docks_alley');
    const flagHints = await repo.suggestAliasHints('flag', 'prolog_don');
    expect(flagHints[0]?.slug).toBe('prologue_done');
  });

  test('a canon flag may be read when its character exists; writes, unknown characters and other names are still reported', async () => {
    const edge = (edge_kind: string, to_slug: string) => ({ from_type: 'scene_def', from_slug: 'canon_reader', edge_kind, to_type: 'flag', to_slug, attrs: {} }) as never;
    await repo.replaceEdgesForSource('scene_def', 'canon_reader', [
      edge('requires_flag', 'canon_marcus_committed'), edge('requires_flag', 'canon_nobody_committed'),
      edge('requires_flag', 'canon_marcus'), edge('sets_flag', 'canon_marcus_committed'),
    ]);
    const mine = (await repo.findDanglingTargets()).filter((d) => d.from_slug === 'canon_reader').map((d) => [d.edge_kind, d.to_slug]);
    expect(mine).toEqual([['requires_flag', 'canon_marcus'], ['requires_flag', 'canon_nobody_committed'], ['sets_flag', 'canon_marcus_committed']]);
  });
});
