import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { runMigrations } from '../../../db/src/migrate.js';

// Migrations 115 (server/) and 014 (db/): finite runs over a database that already has several games per player.
// Collision avoidance: a private scratch database (random suffix, dropped in afterAll), so no shared rows or locks.
const ADMIN_URL = process.env.DATABASE_URL || 'postgresql://las_flores:las_flores_dev_password@localhost:5434/las_flores';
const DB = `lf_runs_${randomBytes(4).toString('hex')}`;
const MIGRATIONS = path.resolve(process.cwd(), '../db/migrations');
const SERVER_SQL = path.resolve(process.cwd(), 'src/database/migrations/115_run_lifecycle.sql');
const DB_SQL = path.join(MIGRATIONS, 'oltp/014_run_lifecycle.sql');
/** Without the header and the server file's own BEGIN/COMMIT (the db runner opens the transaction itself). */
const statements = (sql: string) => sql.slice(sql.indexOf('ALTER TABLE')).replace(/\n+COMMIT;\s*$/, '\n');

describe('run lifecycle migration', () => {
  let admin: pg.Client;
  let pool: pg.Pool;
  let before: string; // db/migrations as they were before 014
  const [many, one, ended, hangouts] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const id = { oldest: '', played: '', newest: '', one: '', ended: '', hungOut: '', idle: '' };
  const sqlstate = async (text: string, params: unknown[] = []) => pool.query(text, params).then(() => undefined, (e) => e.constraint ?? e.code);

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${DB}`);
    const url = new URL(ADMIN_URL);
    url.pathname = `/${DB}`;
    pool = new pg.Pool({ connectionString: url.toString(), max: 2 });
    pool.on('error', () => undefined); // DROP DATABASE ... WITH (FORCE) may reach a closing client
    before = await mkdtemp(path.join(os.tmpdir(), 'runs-migration-'));
    await cp(MIGRATIONS, before, { recursive: true });
    // 015 to 017 build on 014 and have their own suite.
    for (const f of ['014_run_lifecycle.sql', '015_run_clock.sql', '016_run_location.sql', '017_run_credits.sql', '018_run_relationships.sql', '019_run_story_state.sql']) await rm(path.join(before, 'oltp', f));
    await runMigrations('oltp', before, { pool, env: {} });

    const game = async (player: string, at: string) =>
      (await pool.query('INSERT INTO runtime.games (player_id, created_at) VALUES ($1, $2) RETURNING game_id', [player, at])).rows[0].game_id as string;
    for (const [i, p] of [many, one, ended, hangouts].entries()) await pool.query('INSERT INTO identity.players (player_id, handle) VALUES ($1, $2)', [p, `runs_${i}`]);
    id.oldest = await game(many, '2026-01-01');
    id.played = await game(many, '2026-01-02');
    id.newest = await game(many, '2026-01-03');
    id.one = await game(one, '2026-01-01');
    id.ended = await game(ended, '2026-01-01');
    id.hungOut = await game(hangouts, '2026-01-01');
    id.idle = await game(hangouts, '2026-01-02');
    // A hangout touches only the relationship row.
    await pool.query(`INSERT INTO runtime.relationships (game_id, character_id, updated_at) VALUES ($1, 'hana', '2026-02-01')`, [id.hungOut]);
    await pool.query(
      `INSERT INTO runtime.game_dialogue_progress (player_id, game_id, dialogue_slug, current_node_id, revision_id, updated_at)
       VALUES ($1, $2, 'd', 'n', gen_random_uuid(), '2026-02-01')`, [many, id.played]);
    await pool.query(`INSERT INTO runtime.game_flags (player_id, game_id, flag_slug) VALUES ($1, $2, 'met_vera'), ($1, $2, 'canon_old_committed')`, [many, id.oldest]);
    await pool.query(`INSERT INTO runtime.game_flags (player_id, game_id, flag_slug) VALUES ($1, $2, 'camila_santander_ending_lover')`, [ended, id.ended]);
    expect((await runMigrations('oltp', MIGRATIONS, { pool, env: {} })).applied).toEqual(['014_run_lifecycle.sql', '015_run_clock.sql', '016_run_location.sql', '017_run_credits.sql', '018_run_relationships.sql', '019_run_story_state.sql']);
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin?.end();
    if (before) await rm(before, { recursive: true, force: true });
  });

  test('both migration sets run the same statements', async () => {
    expect(statements(await readFile(SERVER_SQL, 'utf8'))).toBe(statements(await readFile(DB_SQL, 'utf8')));
  });

  const snapshot = async () => (await pool.query(
    'SELECT game_id, status, protagonist, heroine, ending_id, canon, ended_at FROM runtime.games ORDER BY created_at, game_id')).rows;

  test('keeps the game played last, abandons the others, deletes nothing; running it again changes nothing', async () => {
    const rows = await snapshot();
    expect(rows).toHaveLength(7);
    const status = Object.fromEntries(rows.map((r) => [r.game_id, r.status]));
    expect(status).toEqual({ [id.oldest]: 'abandoned', [id.played]: 'active', [id.newest]: 'abandoned', [id.one]: 'active', [id.ended]: 'active', [id.hungOut]: 'active', [id.idle]: 'abandoned' });
    expect((await pool.query('SELECT 1 FROM runtime.game_flags')).rowCount).toBe(3);
    await pool.query(await readFile(DB_SQL, 'utf8'));
    expect(await snapshot()).toEqual(rows);
  });

  test('a game that already holds the ending flag waits for its canon choice', async () => {
    expect((await snapshot()).find((r) => r.game_id === id.ended)).toMatchObject({ heroine: 'camila_santander', ending_id: 'camila_santander_lover', canon: false });
  });

  test('the database itself refuses a second active run, bad canon and stored canon flags', async () => {
    expect(await sqlstate('INSERT INTO runtime.games (player_id) VALUES ($1)', [one])).toBe('games_one_active_run_idx');
    expect(await sqlstate('UPDATE runtime.games SET canon = TRUE WHERE game_id = $1', [id.ended])).toBe('games_canon_check');
    expect(await sqlstate(`UPDATE runtime.games SET status = 'completed', ended_at = NOW(), canon = TRUE WHERE game_id = $1`, [id.one])).toBe('games_canon_check');
    expect(await sqlstate(`INSERT INTO runtime.game_flags (player_id, game_id, flag_slug) VALUES ($1, $2, 'canon_x_committed')`, [one, id.one])).toBe('game_flags_not_canon_check');
    const canonRun = `INSERT INTO runtime.games (player_id, status, ended_at, canon, heroine, ending_id, ending_kind, protagonist) VALUES ($1, 'completed', NOW(), TRUE, $2, 'e', 'romance', $3)`;
    expect(await sqlstate(canonRun, [one, 'ana', 'p1'])).toBeUndefined();
    expect(await sqlstate(canonRun, [one, 'ana', 'p2'])).toBe('games_canon_heroine_idx');
    expect(await sqlstate(canonRun, [one, 'eva', 'p1'])).toBe('games_canon_protagonist_idx');
  });
});
