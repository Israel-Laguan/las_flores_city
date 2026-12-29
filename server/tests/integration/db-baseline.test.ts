/**
 * #164 — @las-flores/db baseline: applies db/migrations to EMPTY scratch OLTP + OLAP databases, then checks
 * idempotence, the PII/prompt schema guard, role grants, the new runtime.* tables, the Pg repositories and the
 * SC-315 importer against the migrated schema.
 *
 * Collision avoidance: every database is private to this file (random suffix, dropped in afterAll), so nothing
 * touches the shared las_flores / las_flores_analytics schemas and no schema lock is needed. Roles are
 * cluster-global; the baseline only creates them if missing and this test never sets their passwords.
 */
import { describe, test, expect, beforeAll, afterAll } from '@jest/globals';
import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { closeConnections, withOLTPTransaction } from '@las-flores/infra';
import { runMigrations } from '../../../db/src/migrate.js';
import { assertSchemaClean, findForbiddenColumns, COLUMNS_SQL } from '../../../db/src/schemaGuard.js';
import { importContent } from '../../../db/src/importer/importContent.js';
import {
  PgCommitmentRepository, PgEndingCodexRepository, PgInboxRepository, PgRelationshipRepository, PgStoryThreadRepository,
} from '../../../db/src/runtime/PgSimulationRepositories.js';
import { pgWorldPorts } from '../../../db/src/runtime/PgWorldStateAdapter.js';
import { advanceTime } from '../../../api/runtime/src/index.js';

const ADMIN_URL = process.env.DATABASE_URL || 'postgresql://las_flores:las_flores_dev_password@localhost:5434/las_flores';
const MIGRATIONS = path.resolve(process.cwd(), '../db/migrations');
const suffix = randomBytes(4).toString('hex');
const OLTP_DB = `lf_baseline_oltp_${suffix}`;
const OLAP_DB = `lf_baseline_olap_${suffix}`;
const urlFor = (db: string) => { const u = new URL(ADMIN_URL); u.pathname = `/${db}`; return u.toString(); };

const sqlstate = async (run: () => Promise<unknown>): Promise<string | undefined> => {
  try { await run(); return undefined; } catch (err) { return (err as { code?: string }).code; }
};

describe('@las-flores/db baseline (#164)', () => {
  let admin: pg.Client;
  let oltp: pg.Pool;
  let olap: pg.Pool;
  let rt: pg.PoolClient; // session running as the `runtime` role
  let pl: pg.PoolClient; // session running as the `planning` role
  const playerId = randomUUID();
  let gameId = '';

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${OLTP_DB}`);
    await admin.query(`CREATE DATABASE ${OLAP_DB}`);
    oltp = new pg.Pool({ connectionString: urlFor(OLTP_DB), max: 4 });
    olap = new pg.Pool({ connectionString: urlFor(OLAP_DB), max: 2 });
    // DROP DATABASE ... WITH (FORCE) in afterAll can reach a pooled client that is still closing; pg-pool then emits
    // 57P01 on the pool, and with no listener that is an unhandled error that fails the whole suite (seen in CI).
    for (const p of [oltp, olap]) p.on('error', () => undefined);
    // env: {} — never let inherited PLANNING/RUNTIME_DB_PASSWORD change cluster-global role passwords.
    await runMigrations('oltp', MIGRATIONS, { pool: oltp, env: {} });
    await runMigrations('olap', MIGRATIONS, { pool: olap });
    rt = await oltp.connect();
    await rt.query('SET ROLE runtime');
    pl = await oltp.connect();
    await pl.query('SET ROLE planning');
  }, 60000);

  afterAll(async () => {
    rt?.release(true); pl?.release(true); // destroy, not recycle: these sessions carry SET ROLE
    await oltp?.end(); await olap?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${OLTP_DB} WITH (FORCE)`);
    await admin?.query(`DROP DATABASE IF EXISTS ${OLAP_DB} WITH (FORCE)`);
    await admin?.end();
  });

  test('migrations are idempotent and OLAP gets the analytics baseline', async () => {
    expect((await runMigrations('oltp', MIGRATIONS, { pool: oltp, env: {} })).applied).toEqual([]);
    const { rows } = await olap.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`);
    expect(rows.map((r) => r.table_name)).toEqual(expect.arrayContaining(['player_events', 'player_sessions', 'mystery_progress', 'db_schema_migrations']));
    await expect(olap.query(`INSERT INTO player_events (user_id, event_type) VALUES ($1, 'alignment_locked')`, [randomUUID()])).resolves.toBeDefined();
  });

  test('schema guard passes on the baseline and fires on a PII / prompt column', async () => {
    await expect(assertSchemaClean((sql) => oltp.query(sql))).resolves.toBeUndefined();
    await expect(assertSchemaClean((sql) => olap.query(sql))).resolves.toBeUndefined();
    await oltp.query('CREATE TABLE identity.guard_probe (email TEXT, system_prompt TEXT)');
    try {
      const hits = findForbiddenColumns((await oltp.query(COLUMNS_SQL)).rows);
      expect(hits).toHaveLength(2);
    } finally {
      await oltp.query('DROP TABLE identity.guard_probe');
    }
  });

  test('every table, function and schema is owned by `owner`', async () => {
    const { rows: fns } = await oltp.query(
      `SELECT n.nspname || '.' || p.proname AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('planning','publish','runtime','identity') AND pg_get_userbyid(p.proowner) <> 'owner'`);
    const { rows: schemas } = await oltp.query(
      `SELECT nspname FROM pg_namespace WHERE nspname IN ('planning','publish','runtime','identity') AND pg_get_userbyid(nspowner) <> 'owner'`);
    expect(fns).toEqual([]);
    expect(schemas).toEqual([]);
  });

  test('payload slug CHECK rejects a missing or mismatched slug (NULL must not pass)', async () => {
    const ins = (slug: string, payload: object) => oltp.query(
      `INSERT INTO planning.scene_defs (slug, schema_version, payload, content_hash) VALUES ($1, 1, $2, repeat('a', 64))`, [slug, JSON.stringify(payload)]);
    expect(await sqlstate(() => ins('demo', {}))).toBe('23514');
    expect(await sqlstate(() => ins('demo', { slug: 'other' }))).toBe('23514');
    expect(await sqlstate(() => ins('demo', { slug: 'demo' }))).toBeUndefined();
  });

  test('every object is owned by `owner`', async () => {
    const { rows } = await oltp.query(
      `SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('planning','publish','runtime','identity') AND c.relkind = 'r' AND pg_get_userbyid(c.relowner) <> 'owner'`);
    expect(rows).toEqual([]);
  });

  test('role grants: runtime cannot see planning, planning cannot write runtime state or read identity', async () => {
    expect(await sqlstate(() => rt.query('SELECT 1 FROM planning.scene_defs'))).toBe('42501');
    expect(await sqlstate(() => rt.query('SELECT 1 FROM publish.artifacts'))).toBeUndefined();
    expect(await sqlstate(() => rt.query(`DELETE FROM publish.artifacts`))).toBe('42501');
    expect(await sqlstate(() => pl.query('SELECT 1 FROM identity.players'))).toBe('42501');
    expect(await sqlstate(() => pl.query('SELECT 1 FROM runtime.games'))).toBe('42501');
    expect(await sqlstate(() => pl.query(`INSERT INTO runtime.flag_state (flag_slug) VALUES ('x')`))).toBeUndefined();
    expect(await sqlstate(() => rt.query('DELETE FROM runtime.game_flags'))).toBe('42501');
  });

  test('identity constraints: handle format, zero-PII shape', async () => {
    expect(await sqlstate(() => rt.query(`INSERT INTO identity.players (handle) VALUES ('Bad Handle!')`))).toBe('23514');
    await rt.query('INSERT INTO identity.players (player_id, handle) VALUES ($1, $2)', [playerId, `p_${suffix}`]);
    await rt.query(`INSERT INTO identity.passkeys (credential_id, player_id, public_key, sign_count) VALUES ($1, $2, $3, 0)`,
      [Buffer.from('cred'), playerId, Buffer.from('pk')]);
    const { rows } = await rt.query(`INSERT INTO runtime.games (player_id) VALUES ($1) RETURNING game_id`, [playerId]);
    gameId = rows[0].game_id;
  });

  test('runtime.* constraints', async () => {
    const thread = (state: string, clock: number) => rt.query(
      `INSERT INTO runtime.story_threads (game_id, thread_id, state, clock) VALUES ($1, $2, $3, $4)`, [gameId, `t_${state}_${clock}`, state, clock]);
    expect(await sqlstate(() => thread('ACTIVE', 101))).toBe('23514');
    expect(await sqlstate(() => thread('BOGUS', 5))).toBe('23514');
    expect(await sqlstate(() => thread('CRITICAL', 100))).toBeUndefined();
    expect(await sqlstate(() => rt.query(
      `INSERT INTO runtime.commitments (game_id, commitment_id, character_id, deadline_day, status) VALUES ($1,'c1','ana',3,'LATE')`, [gameId]))).toBe('23514');
    expect(await sqlstate(() => rt.query(
      `INSERT INTO runtime.relationships (game_id, character_id) VALUES ($1, 'ana')`, [randomUUID()]))).toBe('23503');
  });

  test('simulation repositories round-trip as the runtime role', async () => {
    const q = rt.query.bind(rt) as never;
    const rel = new PgRelationshipRepository(q);
    const base = { gameId, characterId: 'ana', trust: 3, familiarity: 2, alignment: 0, tension: 1, debt: 0, visibility: 4,
      status: 'friend', posture: 'open', dailyVibe: 'warm', memory: [{ day: 1 }], flags: { met: true }, lastEncounterDay: 1, lastDecayDay: null };
    await rel.put(base);
    await rel.put({ ...base, trust: 5 });
    expect(await rel.get(gameId, 'ana')).toEqual({ ...base, trust: 5 });
    expect(await rel.get(gameId, 'nobody')).toBeNull();

    const threads = new PgStoryThreadRepository(q);
    await threads.put({ gameId, threadId: 'heist', state: 'ESCALATING', clock: 40, canInterrupt: true, metadata: { a: 1 }, updatedDay: 2 });
    expect((await threads.listForGame(gameId)).find((t) => t.threadId === 'heist')).toMatchObject({ state: 'ESCALATING', clock: 40, canInterrupt: true });

    const commitments = new PgCommitmentRepository(q);
    await commitments.add({ gameId, commitmentId: 'dinner', characterId: 'ana', deadlineDay: 5, sceneId: 'cafe', onMissEffects: [{ trust: -2 }] });
    expect(await commitments.listDue(gameId, 4)).toEqual([]);
    expect((await commitments.listDue(gameId, 5)).map((c) => c.commitmentId)).toEqual(['dinner']);
    expect(await commitments.resolve(gameId, 'dinner', 'MISSED')).toBe(true);
    expect(await commitments.resolve(gameId, 'dinner', 'MET')).toBe(false);

    const inbox = new PgInboxRepository(q);
    await inbox.add({ gameId, characterId: 'ana', eventType: 'sms', payload: { text: 'hi' }, createdDay: 5 });
    const [unread] = await inbox.listUnread(gameId);
    expect(unread).toMatchObject({ eventType: 'sms', payload: { text: 'hi' }, unread: true });
    expect(await inbox.markRead(gameId, unread.eventId)).toBe(true);
    expect(await inbox.listUnread(gameId)).toEqual([]);

    const codex = new PgEndingCodexRepository(q);
    expect(await codex.unlock(playerId, 'ana', 'good')).toBe(true);
    expect(await codex.unlock(playerId, 'ana', 'good')).toBe(false); // player-scoped: replays don't re-unlock
    expect((await codex.list(playerId)).map((e) => e.endingId)).toEqual(['good']);
  });

  test('SC-315 importer populates planning.* idempotently, retires vanished rows, and rejects bad content before writing', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'db-baseline-content-'));
    const put = async (rel: string, body: string) => { await mkdir(path.dirname(path.join(dir, rel)), { recursive: true }); await writeFile(path.join(dir, rel), body); };
    const id = (n: number) => `d1640000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const withTransaction = (async (fn: (c: pg.PoolClient) => Promise<unknown>) => {
      const c = await oltp.connect();
      try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    }) as never;
    try {
      await put('characters/ana_test/char_ana_test.yaml', `id: ${id(1)}\nname: Ana Test\ndescription: x\nbirth_year: 2052\nmetadata:\n  faction: independent\nrelationships: []\n`);
      await put('characters/bo_test/char_bo_test.yaml', `id: ${id(2)}\nname: Bo Test\ndescription: x\n`);
      await put('scenes/cafe/scene_cafe.yaml', `id: ${id(3)}\nname: Cafe\ndescription: x\ndistrict: Port\nweather: rain\n`);
      await put('districts/port/district_port.yaml', 'type: district\nslug: port\nname: Port\nweather: fog\n');
      await put('districts/port/locations/dock/location_dock.yaml', `id: ${id(4)}\ntype: location\nname: Dock\n`);
      // Same slug as a scene (real content has e.g. far_south): must coexist, keyed by (kind, slug).
      await put('districts/port/locations/cafe/location_cafe.yaml', `id: ${id(5)}\ntype: location\nname: Cafe lore\n`);

      expect(await importContent(dir, { withTransaction })).toMatchObject({ characters: 2, locations: 3, districts: 1, changed: 6 });
      expect((await oltp.query('SELECT name, birth_year, payload FROM planning.characters WHERE slug = $1', ['ana_test'])).rows[0])
        .toMatchObject({ name: 'Ana Test', birth_year: 2052, payload: { metadata: { faction: 'independent' } } });
      expect((await oltp.query(`SELECT weather FROM planning.locations WHERE slug = 'cafe' AND kind = 'scene'`)).rows[0].weather).toBe('rain');
      expect((await oltp.query(`SELECT weather FROM planning.districts WHERE slug = 'port'`)).rows[0].weather).toBe('fog');

      expect(await importContent(dir, { withTransaction })).toMatchObject({ changed: 0 }); // idempotent: hashes unchanged

      await rm(path.join(dir, 'characters/bo_test'), { recursive: true });
      expect(await importContent(dir, { withTransaction })).toMatchObject({ changed: 1 }); // a retire-only run still reports it
      expect((await oltp.query(`SELECT retired_at IS NOT NULL AS retired FROM planning.characters WHERE slug = 'bo_test'`)).rows[0].retired).toBe(true);

      // A file moved to another district keeps its payload hash but must still update district_slug.
      await mkdir(path.join(dir, 'districts/north/locations'), { recursive: true });
      await rename(path.join(dir, 'districts/port/locations/dock'), path.join(dir, 'districts/north/locations/dock'));
      await importContent(dir, { withTransaction });
      expect((await oltp.query(`SELECT district_slug FROM planning.locations WHERE slug = 'dock'`)).rows[0].district_slug).toBe('north');

      await expect(importContent(path.join(dir, 'does-not-exist'), { withTransaction })).rejects.toThrow(/ENOENT/);
      expect((await oltp.query(`SELECT count(*)::int AS n FROM planning.locations WHERE retired_at IS NULL`)).rows[0].n).toBeGreaterThan(0);

      await put('characters/ana_test/char_ana_test.yaml', 'name: broken, no id\n');
      await expect(importContent(dir, { withTransaction })).rejects.toThrow(/nothing imported/);
      expect((await oltp.query(`SELECT name FROM planning.characters WHERE slug = 'ana_test'`)).rows[0].name).toBe('Ana Test');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  test('World Tick (#165) runs as the runtime role: clock persists, decay + missed commitment land, rerun is idempotent', async () => {
    const q = rt.query.bind(rt) as never;
    await rt.query(`UPDATE runtime.games SET status = 'abandoned', ended_at = NOW() WHERE player_id = $1 AND status = 'active'`, [playerId]); // one active run each
    const g = (await rt.query('INSERT INTO runtime.games (player_id) VALUES ($1) RETURNING game_id', [playerId])).rows[0].game_id as string;
    await new PgRelationshipRepository(q).put({ gameId: g, characterId: 'ana', trust: 10, familiarity: 5, alignment: 0, tension: 0, debt: 0, visibility: 0,
      status: 'friend', posture: null, dailyVibe: null, memory: [], flags: {}, lastEncounterDay: 1, lastDecayDay: null });
    await new PgCommitmentRepository(q).add({ gameId: g, commitmentId: 'dinner', characterId: 'ana', deadlineDay: 2, sceneId: null, onMissEffects: [] });
    const ports = pgWorldPorts(q);

    await rt.query('BEGIN');
    const r = await advanceTime(ports, g, 48 * 2);
    await rt.query('COMMIT');
    expect(r).toMatchObject({ clock: { day: 3, timeBlocks: 0 }, missedCommitments: ['dinner'] });
    expect(await ports.clock.get(g)).toEqual({ day: 3, timeBlocks: 0 });
    const ana = await new PgRelationshipRepository(q).get(g, 'ana');
    expect(ana).toMatchObject({ trust: 6, familiarity: 3, tension: 12, lastDecayDay: 3 });
    expect((await new PgInboxRepository(q).listUnread(g)).map((e) => e.eventType)).toEqual(['commitment_missed']);

    await rt.query('BEGIN');
    await advanceTime(ports, g, 1); // same day: nothing re-applies
    await rt.query('COMMIT');
    expect(await new PgRelationshipRepository(q).get(g, 'ana')).toEqual(ana);
  });
  test('World Tick writes roll back together when the transaction fails', async () => {
    // This suite owns a private scratch database and generates a new game UUID to avoid fixture collisions.
    const q = rt.query.bind(rt) as never;
    await rt.query(`UPDATE runtime.games SET status = 'abandoned', ended_at = NOW() WHERE player_id = $1 AND status = 'active'`, [playerId]); // one active run each
    const g = (await rt.query('INSERT INTO runtime.games (player_id) VALUES ($1) RETURNING game_id', [playerId])).rows[0].game_id as string;
    const ports = pgWorldPorts(q);
    await ports.relationships.put({ gameId: g, characterId: 'rollback', trust: 10, familiarity: 5, alignment: 0, tension: 0, debt: 0, visibility: 0, status: 'friend', posture: null, dailyVibe: null, memory: [], flags: {}, lastEncounterDay: 1, lastDecayDay: null });
    await new PgCommitmentRepository(q).add({ gameId: g, commitmentId: 'rollback', characterId: 'rollback', deadlineDay: 1, sceneId: null, onMissEffects: [] });
    const before = await ports.relationships.listForGame(g);
    const previousDatabaseUrl = process.env.DATABASE_URL;
    await closeConnections();
    process.env.DATABASE_URL = urlFor(OLTP_DB);
    try {
      await expect(withOLTPTransaction(async (client) => {
        await client.query('SET LOCAL ROLE runtime');
        const txPorts = pgWorldPorts(client.query.bind(client) as never);
        const add = txPorts.inbox.add.bind(txPorts.inbox);
        txPorts.inbox.add = async (event) => {
          await add(event);
          throw new Error('simulated failure during inbox write');
        };
        await advanceTime(txPorts, g, 48);
      })).rejects.toThrow('simulated failure during inbox write');
    } finally {
      await closeConnections();
      if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousDatabaseUrl;
    }
    expect(await ports.clock.get(g)).toEqual({ day: 1, timeBlocks: 0 });
    expect(await ports.relationships.listForGame(g)).toEqual(before);
    expect(await ports.commitments.listPending(g)).toHaveLength(1);
    expect(await ports.inbox.listUnread(g)).toEqual([]);
  });
});
