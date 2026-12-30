import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { runMigrations } from '../../../db/src/migrate.js';

// Migrations 116 to 120 (server/), 015 to 019 (db/): legacy clocks, locations, money, relationships, messages and stories are copied into runs, once.
// Collision avoidance: a private scratch database (random suffix, dropped in afterAll), so no shared rows or locks.
const ADMIN_URL = process.env.DATABASE_URL || 'postgresql://las_flores:las_flores_dev_password@localhost:5434/las_flores';
const DB = `lf_clock_${randomBytes(4).toString('hex')}`;
const MIGRATIONS = path.resolve(process.cwd(), '../db/migrations');
const SERVER_MIGRATIONS = path.resolve(process.cwd(), 'src/database/migrations');
const PAIRS = [['116_run_clock.sql', '015_run_clock.sql'], ['117_run_location.sql', '016_run_location.sql'], ['118_run_credits.sql', '017_run_credits.sql'], ['119_run_relationships.sql', '018_run_relationships.sql'], ['120_run_story_state.sql', '019_run_story_state.sql']];
const NEW = PAIRS.map(([, db]) => db);
const readDb = (file: string) => readFile(path.join(MIGRATIONS, 'oltp', file), 'utf8');
const statements = (sql: string) => sql.slice(sql.search(/^(ALTER|CREATE) TABLE/m)).replace(/\n+COMMIT;\s*$/, '\n');

describe('run clock, location, credits, relationships and story migrations', () => {
  let admin: pg.Client;
  let pool: pg.Pool;
  let before: string; // db/migrations as they were before 015
  const place = Object.fromEntries(['noRun', 'playing', 'waiting', 'past'].map((k) => [k, randomUUID()])); // no such scenes: there is no foreign key
  const [noRun, playing, waiting, past] = Array.from({ length: 4 }, () => randomUUID()); // users
  const [hana, unnamed] = [randomUUID(), randomUUID()]; // characters; the second has no slug
  const game: Record<string, string> = {};
  const clocks = async () => (await pool.query(
    `SELECT m.user_id, g.game_id, g.status, g.current_day, g.time_blocks, g.location_id, g.credits FROM runtime.games g JOIN identity.legacy_user_map m USING (player_id) ORDER BY g.created_at, g.game_id`)).rows;
  const activeClock = async (user: string) => (await clocks()).filter((r) => r.user_id === user && r.status === 'active').map((r) => [r.current_day, r.time_blocks]);

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${DB}`);
    const url = new URL(ADMIN_URL);
    url.pathname = `/${DB}`;
    pool = new pg.Pool({ connectionString: url.toString(), max: 2 });
    pool.on('error', () => undefined); // DROP DATABASE ... WITH (FORCE) may reach a closing client
    before = await mkdtemp(path.join(os.tmpdir(), 'clock-migration-'));
    await cp(MIGRATIONS, before, { recursive: true });
    for (const f of NEW) await rm(path.join(before, 'oltp', f));
    await runMigrations('oltp', before, { pool, env: {} });

    // The part of the legacy tables the copies read.
    await pool.query(`CREATE TABLE public.player_states (user_id UUID PRIMARY KEY, current_day INT NOT NULL, time_blocks INT NOT NULL, current_location_id UUID, credits INT NOT NULL DEFAULT 100,
      story_beat VARCHAR(100) NOT NULL DEFAULT 'prologue', alignment VARCHAR(20) NOT NULL DEFAULT 'neutral', flags JSONB NOT NULL DEFAULT '{}', state JSONB NOT NULL DEFAULT '{}', stats JSONB NOT NULL DEFAULT '{}')`);
    await pool.query(`
      CREATE TABLE public.bank_transactions (user_id UUID NOT NULL, amount INT NOT NULL, currency_type VARCHAR(20) NOT NULL DEFAULT 'creds');
      CREATE TABLE public.mission_reward_claims (user_id UUID NOT NULL, claim_key VARCHAR(255) NOT NULL UNIQUE);
      CREATE TABLE public.user_reputations (user_id UUID NOT NULL, faction VARCHAR(100) NOT NULL, score INT NOT NULL);
      CREATE TABLE public.characters (id UUID PRIMARY KEY, slug TEXT);
      CREATE TABLE public.user_relationships (
        user_id UUID NOT NULL, character_id UUID NOT NULL, friendship_level INT NOT NULL DEFAULT 0, romance_level INT NOT NULL DEFAULT 0,
        trust INT NOT NULL DEFAULT 0, familiarity INT NOT NULL DEFAULT 0, alignment INT NOT NULL DEFAULT 0, tension INT NOT NULL DEFAULT 0,
        debt INT NOT NULL DEFAULT 0, visibility INT NOT NULL DEFAULT 0, bond_level INT NOT NULL DEFAULT 0, daily_vibe INT NOT NULL DEFAULT 0,
        status VARCHAR(20) NOT NULL DEFAULT 'STRANGER', last_interaction_day INT, last_decay_day INT, memory JSONB NOT NULL DEFAULT '{}', flags JSONB NOT NULL DEFAULT '{}');
      CREATE TABLE public.player_sms_threads (
        user_id UUID NOT NULL, character_id UUID, current_node_id VARCHAR(100), chat_history JSONB NOT NULL DEFAULT '[]', unread BOOLEAN NOT NULL DEFAULT FALSE,
        last_npc_message_at TIMESTAMPTZ, updated_at TIMESTAMPTZ DEFAULT NOW())`);
    await pool.query(`INSERT INTO public.characters VALUES ($1, 'hana'), ($2, NULL)`, [hana, unnamed]);
    await pool.query(
      `INSERT INTO public.user_relationships (user_id, character_id, friendship_level, romance_level, trust, debt, bond_level, daily_vibe, status, last_interaction_day, last_decay_day, memory, flags) VALUES
         ($1, $3, 15, 4, 12, -5, 9, -20, 'CONFIDANT', 5, 6, '{"met_at": 3}', '{"kissed": true}'),
         ($2, $3, 1, 0, 0, 7, 0, 0, 'STRANGER', NULL, NULL, '{}', '{}'), ($2, $4, 2, 0, 0, 0, 0, 0, 'ACQUAINTANCE', 40, 41, '{}', '{}')`, [playing, past, hana, unnamed]);
    await pool.query(
      `INSERT INTO public.player_sms_threads (user_id, character_id, current_node_id, chat_history, last_npc_message_at, updated_at) VALUES
         ($1, $2, 'n2', '[{"text": "hi"}]', '2077-01-02Z', NOW()), ($3, $2, NULL, '[]', NULL, '2077-01-01Z'), ($3, NULL, 'lost', '[]', NULL, NOW())`, [playing, hana, past]);
    const legacy = async (user: string, day: number, remaining: number, at: string) => pool.query('INSERT INTO public.player_states VALUES ($1, $2, $3, $4)', [user, day, remaining, at]);
    await legacy(noRun, 12, 0, place.noRun);
    await legacy(playing, 9, 30, place.playing);
    await legacy(waiting, 20, 40, place.waiting);
    await legacy(past, 3, 48, place.past);
    await pool.query('UPDATE public.player_states SET credits = -20 WHERE user_id = $1', [playing]);
    await pool.query('UPDATE public.player_states SET credits = 700 WHERE user_id = $1', [past]);
    await pool.query(`INSERT INTO public.bank_transactions VALUES ($1, -10, 'creds'), ($1, 500, 'gold_credits'), ($2, 50, 'creds')`, [playing, past]);
    await pool.query(`INSERT INTO public.mission_reward_claims VALUES ($1, 'grant_a'), ($2, 'grant_b')`, [playing, past]);
    await pool.query(`INSERT INTO public.user_reputations VALUES ($1, 'syndicate', 7)`, [past]);
    await pool.query(`UPDATE public.player_states SET alignment = 'loyalist', state = '{"act": "two"}', stats = '{"trust": 5}', flags = $2 WHERE user_id = $1`,
      [playing, { met_vera: true, undone: false, odd: 'yes', 'bad slug': true, canon_x_committed: true, camila_santander_ending_lover: true, camila_santander_endings_done: true, layla_relationship_resolved: true, vq_ending_departed: true, camila_story_complete: true }]);
    await pool.query(`UPDATE public.player_states SET story_beat = 'act2' WHERE user_id = $1`, [past]);
    const mint = async (key: string, user: string, status: string, clock: [number, number], ending = false) => {
      const player = (await pool.query('SELECT player_id FROM identity.legacy_user_map WHERE user_id = $1', [user])).rows[0]?.player_id ?? randomUUID();
      await pool.query('INSERT INTO identity.players (player_id, handle) VALUES ($1, $2) ON CONFLICT DO NOTHING', [player, `c_${player.slice(0, 8)}`]);
      await pool.query('INSERT INTO identity.legacy_user_map (user_id, player_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [user, player]);
      game[key] = (await pool.query(
        `INSERT INTO runtime.games (player_id, status, ended_at, current_day, time_blocks, heroine, ending_id, ending_kind)
         VALUES ($1, $2, CASE WHEN $2 <> 'active' THEN NOW() END, $3, $4, $5, $6, $7) RETURNING game_id`,
        [player, status, ...clock, ...(ending ? ['camila_santander', 'camila_santander_lover', 'romance'] : [null, null, null])])).rows[0].game_id;
    };
    await mint('playing', playing, 'active', [2, 5]);
    await mint('waiting', waiting, 'active', [4, 7], true);
    await mint('past', past, 'abandoned', [15, 3]);
    const progress = (key: string, slug: string, state: object, stats: object, beat: string, at: string) => pool.query(
      `INSERT INTO runtime.game_dialogue_progress (player_id, game_id, dialogue_slug, current_node_id, revision_id, state, stats, story_beat, updated_at)
       SELECT player_id, game_id, $2, 'n', gen_random_uuid(), $3, $4, $5, $6 FROM runtime.games WHERE game_id = $1`, [game[key], slug, state, stats, beat, at]);
    await progress('playing', 'old', { act: 'zero' }, {}, 'act0', '2077-01-01');
    await progress('playing', 'new', { act: 'one', only_run: 'yes' }, { trust: 1, wit: 2 }, 'act1', '2077-01-02');
    await progress('past', 'd', { act: 'done' }, {}, 'act9', '2077-01-01');
    await pool.query(`INSERT INTO runtime.game_flags (player_id, game_id, flag_slug) SELECT player_id, game_id, 'in_run' FROM runtime.games WHERE game_id = $1`, [game.playing]);
    await pool.query(`INSERT INTO runtime.relationships (game_id, character_id, trust, daily_vibe, memory, flags, last_encounter_day, last_decay_day)
       VALUES ($1, 'hana', 99, 'warm', '[{"type": "broken_promise"}]', '{"hangout": {"day": 1}, "kissed": false}', 1, 2)`, [game.playing]);
    await pool.query(
      `INSERT INTO runtime.commitments (game_id, commitment_id, character_id, deadline_day, status) VALUES ($1, 'open', 'hana', 4, 'PENDING'), ($1, 'done', 'hana', 1, 'MET')`, [game.playing]);
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin?.end();
    if (before) await rm(before, { recursive: true, force: true });
  });

  test.each(PAIRS)('%s and %s run the same statements', async (server, db) => {
    expect(statements(await readFile(path.join(SERVER_MIGRATIONS, server), 'utf8'))).toBe(statements(await readDb(db)));
  });

  test('a copy that fails leaves nothing behind, and the next run does it all', async () => {
    await pool.query('ALTER TABLE public.player_states RENAME COLUMN time_blocks TO broken');
    await expect(runMigrations('oltp', MIGRATIONS, { pool, env: {} })).rejects.toThrow(/015_run_clock/);
    expect((await pool.query(`SELECT to_regclass('runtime.legacy_copies') AS t`)).rows[0].t).toBeNull();
    await pool.query('ALTER TABLE public.player_states RENAME COLUMN broken TO time_blocks');
    expect((await runMigrations('oltp', MIGRATIONS, { pool, env: {} })).applied).toEqual(NEW);
  });

  test('every player has an active run on the clock they saw; ended and past runs keep theirs', async () => {
    expect(await activeClock(noRun)).toEqual([[12, 48]]); // no time left that day
    expect(await activeClock(playing)).toEqual([[9, 18]]);
    expect(await activeClock(waiting)).toEqual([[4, 7]]);
    expect(await activeClock(past)).toEqual([[3, 0]]);
    expect((await clocks()).find((r) => r.game_id === game.past)).toMatchObject({ status: 'abandoned', current_day: 15, time_blocks: 3 });
    expect((await pool.query('SELECT 1 FROM public.player_states')).rowCount).toBe(4);
  });

  test('each player is still where they were, and past runs do not claim a place', async () => {
    const { rows } = await pool.query(`SELECT m.user_id, g.status, g.location_id FROM runtime.games g JOIN identity.legacy_user_map m USING (player_id)`);
    const at = (user: string, status: string) => rows.filter((r) => r.user_id === user && r.status === status).map((r) => r.location_id);
    expect([noRun, playing, waiting, past].map((u) => at(u, 'active'))).toEqual([[place.noRun], [place.playing], [place.waiting], [place.past]]);
    expect(at(past, 'abandoned')).toEqual([null]);
  });

  test('money moves into the run each player sees; gold stays on the account', async () => {
    const active = Object.fromEntries((await pool.query(
      `SELECT m.user_id, g.game_id, g.credits FROM runtime.games g JOIN identity.legacy_user_map m USING (player_id) WHERE g.status = 'active'`)).rows.map((r) => [r.user_id, r]));
    expect([noRun, playing, waiting, past].map((u) => active[u].credits)).toEqual([100, -20, 100, 700]);
    const run = (u: string) => active[u].game_id;
    expect((await pool.query('SELECT amount, game_id FROM public.bank_transactions ORDER BY amount')).rows)
      .toEqual([{ amount: -10, game_id: run(playing) }, { amount: 50, game_id: run(past) }, { amount: 500, game_id: null }]);
    expect((await pool.query('SELECT claim_key, game_id FROM public.mission_reward_claims ORDER BY 1')).rows)
      .toEqual([{ claim_key: 'grant_a', game_id: run(playing) }, { claim_key: 'grant_b', game_id: run(past) }]);
    expect((await pool.query('SELECT * FROM runtime.reputations')).rows).toEqual([{ game_id: run(past), faction: 'syndicate', score: 7 }]);
  });

  test('days stored with a run move with its clock, settled promises do not', async () => {
    expect((await pool.query('SELECT last_encounter_day, last_decay_day FROM runtime.relationships WHERE game_id = $1', [game.playing])).rows).toEqual([{ last_encounter_day: 8, last_decay_day: 9 }]);
    expect((await pool.query('SELECT commitment_id, deadline_day FROM runtime.commitments ORDER BY 1')).rows).toEqual([{ commitment_id: 'done', deadline_day: 1 }, { commitment_id: 'open', deadline_day: 11 }]);
  });

  test('relationships move into the run each player sees, under the slug, and a run that knew the character keeps the rest', async () => {
    const { rows } = await pool.query(
      `SELECT m.user_id, g.status AS run, r.* FROM runtime.relationships r JOIN runtime.games g USING (game_id) JOIN identity.legacy_user_map m USING (player_id) ORDER BY r.character_id = 'hana'`);
    const of = (user: string, character: string) => rows.find((r) => r.user_id === user && r.character_id === character);
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.run === 'active')).toBe(true);
    expect(of(playing, 'hana')).toMatchObject({
      trust: 12, debt: 0, status: 'CONFIDANT', daily_vibe: 'warm', memory: [{ type: 'broken_promise' }],
      flags: { hangout: { day: 1 }, kissed: true, memory: { met_at: 3 }, meters: { friendship: 15, romance: 4, bond: 9, vibe: -20 } },
    });
    expect(of(past, 'hana')).toMatchObject({ debt: 7, last_encounter_day: null, last_decay_day: null }); // never met: no day appears
    expect(of(past, unnamed)).toMatchObject({ status: 'ACQUAINTANCE', last_encounter_day: 3, last_decay_day: 3 }); // days of an earlier run stop at today
  });

  test('messages move with them', async () => {
    const { rows } = await pool.query(`SELECT m.user_id, t.* FROM runtime.message_threads t JOIN runtime.games g USING (game_id) JOIN identity.legacy_user_map m USING (player_id) ORDER BY t.last_npc_message_at`);
    expect(rows).toMatchObject([
      { user_id: past, character_id: 'hana', current_node_id: null, chat_history: [], unread: false, last_npc_message_at: new Date('2077-01-01Z') },
      { user_id: playing, character_id: 'hana', current_node_id: 'n2', chat_history: [{ text: 'hi' }], unread: false, last_npc_message_at: new Date('2077-01-02Z') },
    ]);
    expect((await pool.query('SELECT 1 FROM public.player_sms_threads')).rowCount).toBe(3);
    expect((await pool.query('SELECT 1 FROM public.user_relationships')).rowCount).toBe(3);
  });

  const stories = async () => (await pool.query(
    `SELECT m.user_id, g.status, g.alignment, g.story_beat, g.state, g.stats, ARRAY(SELECT f.flag_slug FROM runtime.game_flags f WHERE f.game_id = g.game_id ORDER BY 1) AS flags
       FROM runtime.games g JOIN identity.legacy_user_map m USING (player_id) ORDER BY g.created_at, g.game_id`)).rows;

  test('the story moves into the run each player sees, without old ending or canon flags; past runs keep their own', async () => {
    const rows = await stories();
    const of = (user: string, status: string) => rows.find((r) => r.user_id === user && r.status === status);
    const fresh = { alignment: 'neutral', story_beat: null, state: {}, stats: {}, flags: [] };
    expect(of(playing, 'active')).toMatchObject({
      alignment: 'loyalist', story_beat: 'act1', state: { act: 'two', only_run: 'yes' }, stats: { trust: 5, wit: 2 }, flags: ['camila_story_complete', 'in_run', 'met_vera'],
    });
    expect(of(past, 'active')).toMatchObject({ ...fresh, story_beat: 'act2' });
    expect(of(past, 'abandoned')).toMatchObject({ ...fresh, story_beat: 'act9', state: { act: 'done' } });
    expect(of(noRun, 'active')).toMatchObject(fresh);
    expect((await pool.query('SELECT flags FROM public.player_states WHERE user_id = $1', [playing])).rows[0].flags).toHaveProperty('camila_santander_ending_lover', true);
  });

  test('running it again overwrites nothing players did since', async () => {
    await pool.query(`UPDATE runtime.games SET current_day = 10, time_blocks = 1, location_id = gen_random_uuid(), credits = 1,
      alignment = 'fugitive', story_beat = 'act3', state = '{}' WHERE game_id = $1`, [game.playing]);
    await pool.query('UPDATE runtime.relationships SET trust = 50'); // so a second copy would show
    await pool.query('DELETE FROM runtime.message_threads');
    await pool.query('DELETE FROM runtime.game_flags');
    const rows = [await clocks(), await stories()];
    for (const f of NEW) await pool.query(await readDb(f));
    expect([await clocks(), await stories()]).toEqual(rows);
    expect((await pool.query('SELECT DISTINCT trust FROM runtime.relationships')).rows).toEqual([{ trust: 50 }]);
    expect((await pool.query('SELECT 1 FROM runtime.message_threads')).rowCount).toBe(0);
  });

  test('the runtime role may write messages, but not move them to another run or delete them', async () => {
    const { rows } = await pool.query(`SELECT string_agg(attname, ',' ORDER BY attname) AS columns, has_table_privilege('runtime', 'runtime.message_threads', 'DELETE') AS del
      FROM pg_attribute WHERE attrelid = 'runtime.message_threads'::regclass AND attnum > 0 AND has_column_privilege('runtime', attrelid, attnum, 'UPDATE')`);
    expect(rows).toEqual([{ columns: 'chat_history,current_node_id,last_npc_message_at,unread', del: false }]);
  });

  test('the runtime role cannot touch the copy marker', async () => {
    const { rows } = await pool.query(`SELECT has_table_privilege('runtime', 'runtime.legacy_copies', 'SELECT, INSERT, UPDATE, DELETE') AS ok`);
    expect(rows[0].ok).toBe(false);
  });
});
