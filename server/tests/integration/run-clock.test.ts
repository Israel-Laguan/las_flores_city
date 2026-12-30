import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { DIALOGUE_SCHEMA_VERSION, type DialogueDef } from '@las-flores/api-contracts';
import { applyDialogueChoice } from '@las-flores/api-runtime';
import { PgDialogueProgressRepository, PgGameFlagRepository, PgGameRepository, pgWorldPorts, type QueryFn } from '@las-flores/db';
import { deleteCache, queryOLAP, queryOLTP, withOLTPTransaction } from '@las-flores/infra';
import { generateToken } from '../../src/middleware/auth.js';
import '../../src/routes/comms-reply.js';
import { commsRouter } from '../../src/routes/comms.js';
import { performReplyTransaction } from '../../src/routes/comms-reply-helpers.js';
import { performStartThreadTransaction } from '../../src/routes/comms-start-helpers.js';
import { dialogueRouter } from '../../src/routes/dialogue.js';
import { processChoiceInTransaction } from '../../src/routes/dialogue-helpers.js';
import { gigsRouter } from '../../src/routes/gigs.js';
import { playerRouter } from '../../src/routes/player.js';
import { relationshipsRouter } from '../../src/routes/relationships.js';
import { createRuntimeRouter } from '../../src/routes/runtimeRoutes.js';
import { START_LOCATION_ID, lockRun, setRunLocation } from '../../src/database/repositories/RunClock.js';
import { placeAt, readClock, readCredits, readGameId, readLocation, removeRuns, startRunAt } from '../helpers/runClock.js';

// The run's clock and location behind the HTTP API: sleep, rent, movement, gigs, dialogue and the day-30 ending.
// Collision avoidance: every id below is random and removed in afterAll. Gigs are shipped content, only read.
const [USER, OTHER, HOME, CAFE, CHARACTER, NEAR, FAR] = Array.from({ length: 7 }, () => randomUUID());
const GIG_NOODLE = '880e8400-e29b-41d4-a716-446655440001'; // 16 blocks, pays 50
const tag = USER.slice(0, 8);

const app = express();
app.use(express.json());
app.use('/player', playerRouter);
app.use('/gigs', gigsRouter);
app.use('/relationships', relationshipsRouter);
app.use('/comms', commsRouter);
app.use('/dialogue', dialogueRouter);
app.use('/runtime', createRuntimeRouter());
let server: Server;

async function call(method: string, path: string, body?: unknown, user = USER) {
  const res = await fetch(`http://localhost:${(server.address() as AddressInfo).port}${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${generateToken(user)}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const sleep = async (day: number, user = USER) => call('POST', '/player/sleep', { day, gameId: await readGameId(user) }, user);
const move = (to: string) => call('POST', '/player/move', { target_location_id: to });
const state = async (user = USER) => (await call('GET', '/player/state', undefined, user)).body.data;
const run = async (gameId: string) => (await queryOLTP('SELECT * FROM runtime.games WHERE game_id = $1', [gameId])).rows[0];
const rents = async () => (await queryOLTP(`SELECT 1 FROM bank_transactions WHERE user_id = $1 AND reference_type = 'rent'`, [USER])).rows.length;
const credits = () => readCredits(USER);

const node = (id: string, extra = {}) => ({ id, type: 'narrator' as const, text: id, ...extra });
const DIALOGUE: DialogueDef = {
  schema_version: DIALOGUE_SCHEMA_VERSION, slug: `run_clock_${tag}`, title: 'd', start_node_id: 'a',
  nodes: {
    a: node('a', { choices: [
      { id: 'talk', text: 'talk', next_node_id: 'b', time_block_cost: 2 },
      { id: 'love', text: 'love', next_node_id: 'c', time_block_cost: 2 },
    ] }),
    b: node('b', { is_end: true, effects: { flag_set: { talked: true } } }),
    c: node('c', { is_end: true, effects: { flag_set: { camila_santander_ending_lover: true } } }),
  },
};
/** A runtime dialogue choice the way the route applies it: one transaction, Postgres ports. */
const choose = (ids: { playerId: string; gameId: string }, choiceId: string) => withOLTPTransaction((client) => {
  const q = client.query.bind(client) as QueryFn;
  return applyDialogueChoice(
    { runs: new PgGameRepository(q), flags: new PgGameFlagRepository(q), progress: new PgDialogueProgressRepository(q), world: pgWorldPorts(q) },
    { ...ids, dialogue: DIALOGUE, revisionId: randomUUID(), choiceId, lastDay: 30 });
});

beforeAll(async () => {
  await queryOLTP(`INSERT INTO districts (id, name, slug, description, x, y) VALUES ($1, $3, $3, '', 0, 0), ($2, $4, $4, '', 0, 4)`, [NEAR, FAR, `rc-near-${tag}`, `rc-far-${tag}`]);
  await queryOLTP(
    `INSERT INTO scenes (id, name, description, district_id, metadata) VALUES
       ($1, 'Home', '', $3, '{"accessible": true, "is_sleep_location": true}'), ($2, 'Cafe', '', $4, '{"accessible": true}')`, [HOME, CAFE, NEAR, FAR]);
  await queryOLTP(`INSERT INTO characters (id, name, description) VALUES ($1, $2, '')`, [CHARACTER, `rc_${tag}`]);
  for (const id of [USER, OTHER]) {
    await queryOLTP(`INSERT INTO users (id, email, username, display_name) VALUES ($1, $2, $3, 'Run Clock')`, [id, `${id}@example.com`, `rc_${id.slice(0, 13)}`]);
    await queryOLTP('INSERT INTO player_states (user_id, current_location_id) VALUES ($1, $2)', [id, HOME]);
  }
  await new Promise<void>((resolve) => { server = app.listen(0, resolve); });
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  const users = [USER, OTHER];
  await removeRuns(...users);
  for (const t of ['bank_transactions', 'player_sms_threads', 'user_relationships', 'user_gig_reputation', 'player_states']) {
    if ((await queryOLTP('SELECT to_regclass($1) AS t', [t])).rows[0].t) await queryOLTP(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [users]);
  }
  await queryOLTP('DELETE FROM users WHERE id = ANY($1)', [users]);
  await queryOLTP('DELETE FROM characters WHERE id = $1', [CHARACTER]);
  await queryOLTP('DELETE FROM scenes WHERE id = ANY($1)', [[HOME, CAFE]]);
  await queryOLTP('DELETE FROM districts WHERE id = ANY($1)', [[NEAR, FAR]]);
  await queryOLAP('DELETE FROM player_events WHERE user_id = ANY($1)', [users]);
});

beforeEach(async () => {
  delete process.env.RUN_DAY_LIMIT_ENABLED;
  await queryOLTP('UPDATE player_states SET credits = 100, current_location_id = $2 WHERE user_id = $1', [USER, HOME]);
  await queryOLTP('DELETE FROM bank_transactions WHERE user_id = $1', [USER]);
});

/** Starts a run at this clock and drops the cached state, which a direct write does not. */
async function at(day: number, remaining: number) {
  const ids = await startRunAt(USER, { day, remaining });
  await deleteCache(`user:state:${USER}`);
  return ids;
}

describe('sleep and rent', () => {
  test('parallel and repeated requests for one night charge one rent', async () => {
    await at(1, 20);
    const all = await Promise.all([sleep(1), sleep(1), sleep(1), sleep(1)]);
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(all.filter((r) => r.body.data.already_slept)).toHaveLength(3);
    expect(all.every((r) => r.body.data.current_day === 2 && r.body.data.credits === 90)).toBe(true);
    expect((await sleep(1)).body.data).toMatchObject({ already_slept: true, current_day: 2, time_blocks: 48 });
    expect([await credits(), await rents()]).toEqual([90, 1]);
  });

  test('a day that is not the current one is refused, a request without day or run is a bad request', async () => {
    await at(5, 20);
    for (const day of [3, 6]) expect(await sleep(day)).toMatchObject({ status: 409, body: { error: 'day_mismatch' } });
    const { gameId } = await state();
    for (const body of [{}, { gameId }, { day: 5 }, { day: 5, gameId: null }, { day: 5, gameId: '' }]) {
      expect((await call('POST', '/player/sleep', body)).status).toBe(400);
    }
    expect(await readClock(USER)).toEqual({ current_day: 5, time_blocks: 20 });
    expect(await rents()).toBe(0);
  });

  test('a late retry from an earlier run does not touch the new one', async () => {
    await at(1, 20);
    const { gameId } = await state();
    const retry = () => call('POST', '/player/sleep', { day: 1, gameId });
    expect((await retry()).body.data.current_day).toBe(2);
    expect((await retry()).body.data.already_slept).toBe(true);
    await call('POST', `/runtime/games/${gameId}/abandon`);
    await call('POST', '/runtime/games');
    await placeAt(USER, HOME);
    expect(await retry()).toMatchObject({ status: 409, body: { error: 'run_ended' } });
    expect(await readClock(USER)).toEqual({ current_day: 1, time_blocks: 48 });
    expect([await credits(), await rents()]).toEqual([100, 1]);
  });
});

describe('movement', () => {
  test('time runs out inside the day, and only the way home stays open', async () => {
    await at(1, 4);
    expect((await move(CAFE)).body.data).toMatchObject({ tb_cost: 3, time_blocks_remaining: 1 });
    expect((await move(HOME)).body.data).toMatchObject({ tb_cost: 1, time_blocks_remaining: 0 });
    expect(await move(CAFE)).toMatchObject({ status: 403, body: { error: 'exhausted' } });
    expect((await sleep(1)).body.data).toMatchObject({ current_day: 2, time_blocks: 48 });
  });

  test('parallel trips are paid one after the other, from where the player then is', async () => {
    await at(1, 20);
    const all = await Promise.all([move(CAFE), move(CAFE), move(CAFE)]);
    expect(all.map((r) => r.status).sort()).toEqual([200, 400, 400]);
    expect([await readLocation(USER), (await readClock(USER)).time_blocks]).toEqual([CAFE, 17]);
  });

  test('sleep looks at where the player is once their trip is done', async () => {
    await at(1, 20);
    // The trip holds the run's lock while sleep is requested; without the lock sleep would still see Home.
    const { pending } = await withOLTPTransaction(async (client) => {
      const run = await lockRun(client, USER);
      const request = sleep(1);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await setRunLocation(client, run, CAFE);
      return { pending: request };
    });
    expect(await pending).toMatchObject({ status: 403 });
    expect([(await readClock(USER)).current_day, await rents()]).toEqual([1, 0]);
  });

  test('a trip that takes the last block of the run still arrives', async () => {
    process.env.RUN_DAY_LIMIT_ENABLED = 'true';
    const { gameId } = await at(30, 3);
    expect((await move(CAFE)).body.data).toMatchObject({ to_location_id: CAFE, time_blocks_remaining: 0 });
    expect(await run(gameId)).toMatchObject({ status: 'completed', ending_kind: 'time_limit', location_id: CAFE });
    expect(await state()).toMatchObject({ locationId: CAFE });
  });
});

describe('one clock per run', () => {
  test('a new run starts at day 1 at the start, the past run keeps its clock and place; the cached state follows', async () => {
    const first = await at(7, 11);
    await placeAt(USER, CAFE);
    await deleteCache(`user:state:${USER}`);
    expect(await state()).toMatchObject({ currentDay: 7, timeBlocks: 11, locationId: CAFE });
    expect((await call('POST', `/runtime/games/${first.gameId}/abandon`)).status).toBe(200);
    expect(await state()).toMatchObject({ currentDay: 7, timeBlocks: 11, locationId: CAFE }); // finished runs stay readable
    const second = (await call('POST', '/runtime/games')).body.data.gameId;
    expect(await state()).toMatchObject({ currentDay: 1, timeBlocks: 48, locationId: START_LOCATION_ID });
    await placeAt(USER, HOME);
    await sleep(1);
    expect(await run(second)).toMatchObject({ current_day: 2 });
    expect(await run(first.gameId)).toMatchObject({ current_day: 7, time_blocks: 37, status: 'abandoned', location_id: CAFE });
  });

  test('legacy actions and runtime dialogue spend from the same clock', async () => {
    const ids = await at(1, 20);
    expect((await choose(ids, 'talk')).timeBlocksRemaining).toBe(18);
    expect((await call('POST', '/gigs/execute', { gigId: GIG_NOODLE })).body.newTimeBlocks).toBe(2);
    expect(await readClock(USER)).toEqual({ current_day: 1, time_blocks: 2 });
  });

  test('one player cannot settle or spend the time of another', async () => {
    const { gameId } = await at(3, 30);
    await startRunAt(OTHER);
    expect((await call('POST', `/runtime/games/${gameId}/abandon`, undefined, OTHER)).status).toBe(404);
    expect((await sleep(1, OTHER)).body.data.current_day).toBe(2);
    expect(await run(gameId)).toMatchObject({ current_day: 3, time_blocks: 18, status: 'active' });
  });
});

describe('a finished run', () => {
  test('refuses sleep, movement, gigs, relationships, messages and dialogue, and changes nothing', async () => {
    const { gameId } = await at(4, 30);
    expect(await call('POST', `/runtime/games/${gameId}/abandon`)).toMatchObject({ status: 200, body: { data: { run: { status: 'abandoned' } } } });
    const tree = { id: randomUUID(), start_node_id: 's', nodes: { s: { id: 's', text: 'hi', choices: [] } } };
    for (const r of [await sleep(4), await move(CAFE), await call('POST', '/relationships/' + CHARACTER + '/interact', { interactionKey: 'check_in' }), await call('POST', '/gigs/execute', { gigId: GIG_NOODLE })]) {
      expect(r).toMatchObject({ status: 409, body: { error: 'run_ended' } });
    }
    const over = { code: 'run_ended' };
    await expect(performStartThreadTransaction(USER, CHARACTER, tree)).rejects.toMatchObject(over);
    await expect(performReplyTransaction(USER, CHARACTER, 'c', tree as never)).rejects.toMatchObject(over);
    await expect(processChoiceInTransaction(USER, tree.id, 0, { id: 'c', text: 'c', next_node_id: 's' } as never, 's', tree.nodes as never)).rejects.toMatchObject(over);
    expect(await run(gameId)).toMatchObject({ current_day: 4, time_blocks: 18, status: 'abandoned' });
    expect([await credits(), await rents()]).toEqual([100, 0]);
    expect((await queryOLTP('SELECT 1 FROM player_sms_threads WHERE user_id = $1', [USER])).rows).toHaveLength(0);
  });
});

test('a check-in locks the player before the relationship, like the decay worker', async () => {
  const checkIn = () => call('POST', `/relationships/${CHARACTER}/interact`, { interactionKey: 'check_in' });
  await at(1, 20);
  expect((await checkIn()).status).toBe(200); // now there is a row to lock
  await at(2, 20);
  const { pending } = await withOLTPTransaction(async (worker) => {
    await worker.query('SELECT 1 FROM player_states WHERE user_id = $1 FOR UPDATE', [USER]);
    const { pid } = (await worker.query('SELECT pg_backend_pid() AS pid')).rows[0];
    const request = checkIn();
    const waits = async () => (await queryOLTP('SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))', [pid])).rows.length > 0;
    for (let i = 0; i < 100 && !(await waits()); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await waits()).toBe(true);
    await worker.query('SELECT 1 FROM user_relationships WHERE user_id = $1 FOR UPDATE NOWAIT', [USER]);
    return { pending: request };
  });
  expect((await pending).status).toBe(200);
});

describe('day 30', () => {
  test('is off unless the setting is on', async () => {
    await at(30, 5);
    expect((await sleep(30)).body.data).toMatchObject({ current_day: 31, credits_deducted: 10 });
  });

  test('parallel sleeps end the run once, without rent or a next day', async () => {
    process.env.RUN_DAY_LIMIT_ENABLED = 'true';
    const { gameId } = await at(30, 5);
    const all = await Promise.all([sleep(30), sleep(30), sleep(30)]);
    expect(all.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(all.find((r) => r.status === 200)?.body.data).toMatchObject({ run_ended: true, rent_paid: false, credits_deducted: 0, current_day: 30, time_blocks: 0 });
    expect(await run(gameId)).toMatchObject({ status: 'completed', canon: false, heroine: null, ending_kind: 'time_limit' });
    expect([await credits(), await rents()]).toEqual([100, 0]);
  });

  test('a gig that takes the last block is paid and ends the run', async () => {
    process.env.RUN_DAY_LIMIT_ENABLED = 'true';
    const { gameId } = await at(30, 16);
    expect((await call('POST', '/gigs/execute', { gigId: GIG_NOODLE })).status).toBe(200);
    expect(await credits()).toBe(150);
    expect((await run(gameId)).status).toBe('completed');
    expect((await sleep(30)).body.error).toBe('run_ended');
  });

  test('the run that just ended stays the current one, also when a newer one was abandoned before', async () => {
    process.env.RUN_DAY_LIMIT_ENABLED = 'true';
    const { playerId, gameId } = await at(30, 16);
    await queryOLTP(`INSERT INTO runtime.games (player_id, status, created_at, ended_at) VALUES ($1, 'abandoned', NOW() + INTERVAL '1 second', NOW())`, [playerId]);
    expect((await call('POST', '/gigs/execute', { gigId: GIG_NOODLE })).status).toBe(200);
    expect(await run(gameId)).toMatchObject({ status: 'completed', credits: 150 });
    expect(await state()).toMatchObject({ gameId, currentDay: 30, timeBlocks: 0, credits: 150 });
  });

  test('dialogue: a costly choice is refused, the last block ends the run, a romance on it wins', async () => {
    const refused = await at(30, 1);
    await expect(choose(refused, 'talk')).rejects.toMatchObject({ code: 'insufficient_time_blocks' });
    expect(await readClock(USER)).toEqual({ current_day: 30, time_blocks: 1 });

    const last = await at(30, 2);
    const both = await Promise.allSettled([choose(last, 'talk'), choose(last, 'talk')]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await run(last.gameId)).toMatchObject({ status: 'completed', ending_kind: 'time_limit' });

    const romance = await at(30, 2);
    expect(await choose(romance, 'love')).not.toHaveProperty('runEnded');
    expect(await run(romance.gameId)).toMatchObject({ status: 'active', ending_kind: 'romance', heroine: 'camila_santander' });
  });
});

test('a player without a run gets one that continues the legacy clock and place', async () => {
  await removeRuns(USER);
  await queryOLTP('UPDATE player_states SET current_day = 6, time_blocks = 9 WHERE user_id = $1', [USER]);
  expect(await readClock(USER)).toEqual({ current_day: 6, time_blocks: 9 });
  expect(await readLocation(USER)).toBe(HOME);
  const all = await Promise.all([move(CAFE), move(CAFE)]);
  expect(all.map((r) => r.status).sort()).toEqual([200, 400]); // the second one is already there
  expect(await readClock(USER)).toEqual({ current_day: 6, time_blocks: 6 });
  expect(await readLocation(USER)).toBe(CAFE);
  expect((await queryOLTP('SELECT current_day, time_blocks, current_location_id FROM player_states WHERE user_id = $1', [USER])).rows[0])
    .toEqual({ current_day: 6, time_blocks: 9, current_location_id: HOME });
});

test('the endpoints that took values from the client are gone', async () => {
  for (const path of ['update', 'set-flag', 'spend-time-blocks']) {
    expect((await fetch(`http://localhost:${(server.address() as AddressInfo).port}/player/${path}`, { method: 'POST' })).status).toBe(404);
  }
});
