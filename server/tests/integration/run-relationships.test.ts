import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { PgRelationshipRepository } from '@las-flores/db';
import { deleteCache, getCache, queryOLAP, queryOLTP, setCache, withOLTPTransaction } from '@las-flores/infra';
import { upsertCharacter } from '../../src/content/content-upserts.js';
import { applyLegacyRelationshipChange, getRelationshipForFilter } from '../../src/database/repositories/RelationshipRepository.js';
import { lockRun } from '../../src/database/repositories/RunClock.js';
import { generateToken } from '../../src/middleware/auth.js';
import { performReplyTransaction } from '../../src/routes/comms-reply-helpers.js';
import { performStartThreadTransaction } from '../../src/routes/comms-start-helpers.js';
import { commsRouter } from '../../src/routes/comms.js';
import { locationRouter } from '../../src/routes/location.js';
import { getSceneRelationships } from '../../src/routes/location.npcs.js';
import { playerRouter } from '../../src/routes/player.js';
import { relationshipsRouter } from '../../src/routes/relationships.js';
import { createRuntimeRouter } from '../../src/routes/runtimeRoutes.js';
import { readClock, readGameId, removeRuns, seedRelationship, startRunAt } from '../helpers/runClock.js';

// Relationships and messages belong to the run: a new run starts without them, a finished one stays readable, and only
// sleep makes a relationship decay. Collision avoidance: every id is random and removed in afterAll.
const [USER, HOME, DISTRICT, HANA, UNNAMED] = Array.from({ length: 5 }, () => randomUUID());
const tag = USER.slice(0, 8);
const SLUG = `hana_${tag}`;

const app = express();
app.use(express.json());
app.use('/player', playerRouter);
app.use('/relationships', relationshipsRouter);
app.use('/comms', commsRouter);
app.use('/location', locationRouter);
app.use('/runtime', createRuntimeRouter());
let server: Server;

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`http://localhost:${(server.address() as AddressInfo).port}${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${generateToken(USER)}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const checkIn = () => call('POST', `/relationships/${HANA}/interact`, { interactionKey: 'check_in' });
const inbox = async () => (await call('GET', '/comms/inbox')).body.data.threads;
const sleep = async (day: number) => call('POST', '/player/sleep', { day, gameId: await readGameId(USER) });
const inRun = async (gameId: string) => new PgRelationshipRepository().get(gameId, SLUG);

const TREE = { start_node_id: 's', nodes: {
  s: { id: 's', text: 'hi', choices: [{ id: 'yes', text: 'yes', next_node_id: 'e', relationship_change: { stat: 'friendship', amount: 5 }, time_block_cost: { amount: 2 } }] },
  e: { id: 'e', text: 'bye', choices: [], effects: { relationship_effect: { romance: 4, memory: { said_yes: 1 }, status: 'CONFIDANT' } } },
} };

beforeAll(async () => {
  await queryOLTP(`INSERT INTO districts (id, name, slug, description, x, y) VALUES ($1, $2, $2, '', 0, 0)`, [DISTRICT, `rr-${tag}`]);
  await queryOLTP(`INSERT INTO scenes (id, name, description, district_id, metadata) VALUES ($1, 'Home', '', $2, '{"accessible": true, "is_sleep_location": true}')`, [HOME, DISTRICT]);
  await queryOLTP(`INSERT INTO characters (id, name, description, slug) VALUES ($1, $2, '', $3)`, [HANA, SLUG, SLUG]);
  await queryOLTP(`INSERT INTO users (id, email, username, display_name) VALUES ($1, $2, $3, 'Run Relationships')`, [USER, `${USER}@example.com`, `rr_${tag}`]);
  await queryOLTP('INSERT INTO player_states (user_id, current_location_id) VALUES ($1, $2)', [USER, HOME]);
  await new Promise<void>((resolve) => { server = app.listen(0, resolve); });
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await removeRuns(USER);
  await queryOLTP('DELETE FROM bank_transactions WHERE user_id = $1', [USER]);
  await queryOLTP('DELETE FROM player_states WHERE user_id = $1', [USER]);
  await queryOLTP('DELETE FROM users WHERE id = $1', [USER]);
  await queryOLTP('DELETE FROM characters WHERE id = ANY($1::uuid[])', [[HANA, UNNAMED]]);
  await queryOLTP('DELETE FROM scenes WHERE id = $1', [HOME]);
  await queryOLTP('DELETE FROM districts WHERE id = $1', [DISTRICT]);
  await queryOLAP('DELETE FROM player_events WHERE user_id = $1', [USER]);
});

beforeEach(async () => {
  delete process.env.RUN_DAY_LIMIT_ENABLED;
  await Promise.all([deleteCache(`user:state:${USER}`), deleteCache(`user:sms:inbox:${USER}`)]);
});

test('a finished run stays readable; the next one starts with strangers and an empty phone', async () => {
  const { gameId } = await startRunAt(USER, { day: 20 });
  expect((await checkIn()).body.data.snapshot).toMatchObject({ characterId: HANA, axes: { familiarity: 1 }, bondLevel: 1, dailyVibe: 5, lastInteractionDay: 20 });
  await performStartThreadTransaction(USER, HANA, TREE);
  expect(await inbox()).toMatchObject([{ characterId: HANA, unread: true, relationship: { bondLevel: 1 }, lastMessage: { text: 'hi' } }]);

  expect((await call('POST', `/runtime/games/${gameId}/abandon`)).status).toBe(200);
  expect(await inbox()).toHaveLength(1);
  expect((await call('GET', `/comms/thread/${HANA}`)).body.data.chatHistory).toHaveLength(1);
  expect((await call('GET', `/relationships/${HANA}`)).body.data).toMatchObject({ dailyVibe: 5 });
  expect((await call('POST', '/comms/read', { characterId: HANA })).body.data).toEqual({ updated: 1 }); // reading is not gameplay
  expect((await inbox())[0].unread).toBe(false);

  expect((await call('POST', '/runtime/games')).status).toBeLessThan(300);
  expect(await readGameId(USER)).not.toBe(gameId);
  expect(await inbox()).toEqual([]);
  expect((await call('GET', `/comms/thread/${HANA}`)).status).toBe(404);
  expect((await call('GET', `/relationships/${HANA}`)).body.data).toBeNull();
  expect((await getSceneRelationships(USER, [HANA])).size).toBe(0);
  expect((await checkIn()).status).toBe(200);
  expect(await inRun(gameId)).toMatchObject({ familiarity: 1, lastEncounterDay: 20 });
});

test('what a slow request cached about the previous run is not shown in the next one', async () => {
  const { gameId } = await startRunAt(USER, { day: 20 });
  await performStartThreadTransaction(USER, HANA, TREE);
  const keys = [`user:sms:inbox:${USER}`, `user:state:${USER}`, `user:location:${USER}:${HOME}`];
  const reads = async () => [(await inbox()).length, (await call('GET', '/player/state')).body.data.currentDay];
  expect(await reads()).toEqual([1, 20]);
  expect((await call('GET', `/location/${HOME}`)).status).toBe(200);
  const entries = await Promise.all(keys.map((key) => getCache<{ gameId: string }>(key)));
  expect(entries.map((entry) => entry?.gameId)).toEqual([gameId, gameId, gameId]);
  await call('POST', `/runtime/games/${gameId}/abandon`);
  await call('POST', '/runtime/games');
  await Promise.all(keys.map((key, i) => setCache(key, entries[i], 60))); // the slow request writes after the clear
  expect(await reads()).toEqual([0, 1]);
  await call('GET', `/location/${HOME}`);
  expect((await getCache<{ gameId: string }>(keys[2]))?.gameId).toBe(await readGameId(USER));
});

test('a character that gets its slug later keeps its relationships and messages', async () => {
  const slug = `late_${tag}`;
  const data = { id: UNNAMED, name: slug, description: 'x' };
  await upsertCharacter(data);
  const { gameId } = await startRunAt(USER, { day: 4 });
  await seedRelationship(USER, UNNAMED, { trust: 12, friendship: 7, lastEncounterDay: 2 });
  await performStartThreadTransaction(USER, UNNAMED, TREE);
  // Runtime dialogue names characters by slug, so it may have met them already.
  await queryOLTP(`INSERT INTO runtime.relationships (game_id, character_id, trust, flags, last_encounter_day) VALUES ($1, $2, 1, '{"hangout": {"day": 3}}', 3)`, [gameId, slug]);
  await queryOLTP(`INSERT INTO runtime.message_threads (game_id, character_id, chat_history) VALUES ($1, $2, '[{"text": "stray"}]')`, [gameId, slug]);
  await upsertCharacter(data, slug);
  await upsertCharacter(data, slug);
  expect(await getRelationshipForFilter(USER, UNNAMED)).toMatchObject({ axes: { trust: 12 }, friendshipLevel: 7, lastInteractionDay: 3 });
  expect(await inbox()).toMatchObject([{ characterId: UNNAMED, lastMessage: { text: 'hi' }, relationship: { axes: { trust: 12 } } }]);
  expect((await queryOLTP('SELECT character_id FROM runtime.message_threads WHERE game_id = $1', [gameId])).rows).toEqual([{ character_id: slug }]);
  expect((await queryOLTP('SELECT character_id, flags->\'hangout\' AS hangout FROM runtime.relationships WHERE game_id = $1', [gameId])).rows)
    .toEqual([{ character_id: slug, hangout: { day: 3 } }]);
});

test('a check-in counts once however the id is written', async () => {
  await startRunAt(USER, { day: 1, remaining: 20 });
  const ids = [HANA.toUpperCase(), HANA.replaceAll('-', ''), HANA];
  const results = [];
  for (const id of ids) results.push(await call('POST', `/relationships/${id}/interact`, { interactionKey: 'check_in' }));
  expect(results.map((r) => r.status)).toEqual([200, 409, 409]);
  expect(results[0].body.data.snapshot).toMatchObject({ characterId: HANA, bondLevel: 1 });
});

describe('neglect', () => {
  test('each night takes its share, in a second run from its first night', async () => {
    const first = await startRunAt(USER, { day: 25 });
    await seedRelationship(USER, HANA, { trust: 50, lastEncounterDay: 25, lastDecayDay: 25 });
    await call('POST', `/runtime/games/${first.gameId}/abandon`);
    await call('POST', '/runtime/games');
    await queryOLTP('UPDATE runtime.games SET location_id = $2 WHERE game_id = $1', [await readGameId(USER), HOME]);
    await seedRelationship(USER, HANA, { trust: 10, familiarity: 5, vibe: -15, bond: 3, lastEncounterDay: 1 });
    expect((await sleep(1)).status).toBe(200);
    expect(await getRelationshipForFilter(USER, HANA)).toMatchObject({ axes: { trust: 8, familiarity: 4, tension: 1 }, dailyVibe: -5, bondLevel: 3 });
    expect((await sleep(1)).body.data.already_slept).toBe(true); // a retry decays nothing
    expect((await sleep(2)).status).toBe(200);
    expect(await getRelationshipForFilter(USER, HANA)).toMatchObject({ axes: { trust: 6, familiarity: 3, tension: 2 }, dailyVibe: 0 });
    expect(await inRun(first.gameId)).toMatchObject({ trust: 50, lastDecayDay: 25 });
  });
});

describe('one row for legacy actions and runtime dialogue', () => {
  test('a reply applies its changes to the row runtime dialogue reads', async () => {
    const { gameId } = await startRunAt(USER, { day: 3, remaining: 10 });
    await performStartThreadTransaction(USER, HANA, TREE);
    expect((await performReplyTransaction(USER, HANA, 'yes', TREE)).status).toBe(200);
    expect(await inRun(gameId)).toMatchObject({
      status: 'CONFIDANT', familiarity: 5, visibility: 5, trust: 2, tension: 2, lastEncounterDay: 3,
      flags: { meters: { friendship: 5, romance: 4, bond: 5 }, memory: { said_yes: 1 } },
    });
    expect((await call('GET', `/comms/thread/${HANA}`)).body.data).toMatchObject({ currentNodeId: 'e', friendshipLevel: 5, romanceLevel: 4 });
    expect((await call('GET', `/relationships/${HANA}`)).body.data).toMatchObject({ memory: { said_yes: 1 }, flags: {} });
  });

  test('friendship and romance changes add up and stop at the limits', async () => {
    await startRunAt(USER, { day: 2 });
    const change = (stat: 'friendship' | 'romance', amount: number) => withOLTPTransaction(async (client) => {
      await lockRun(client, USER);
      await applyLegacyRelationshipChange(client, USER, HANA, stat, amount);
    });
    await change('friendship', 9);
    await change('romance', 5);
    expect(await getRelationshipForFilter(USER, HANA)).toMatchObject({
      friendshipLevel: 9, romanceLevel: 5, bondLevel: 14, axes: { trust: 4, familiarity: 9, visibility: 14, tension: 2 }, lastInteractionDay: 2 });
    await change('friendship', 200);
    expect(await getRelationshipForFilter(USER, HANA)).toMatchObject({ friendshipLevel: 100, bondLevel: 100, axes: { familiarity: 100, trust: 100 } });
  });

  test('two check-ins at once count once and cost one block', async () => {
    await startRunAt(USER, { day: 1, remaining: 20 });
    expect((await Promise.all([checkIn(), checkIn()])).map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await readClock(USER)).time_blocks).toBe(19);
    expect(await getRelationshipForFilter(USER, HANA)).toMatchObject({ bondLevel: 1 });
  });

  test('the check-in that takes the last block of the run still counts', async () => {
    process.env.RUN_DAY_LIMIT_ENABLED = 'true';
    const { gameId } = await startRunAt(USER, { day: 30, remaining: 1 });
    expect((await checkIn()).status).toBe(200);
    expect((await queryOLTP('SELECT status FROM runtime.games WHERE game_id = $1', [gameId])).rows[0].status).toBe('completed');
    expect(await inRun(gameId)).toMatchObject({ familiarity: 1 });
    expect(await checkIn()).toMatchObject({ status: 409, body: { error: 'run_ended' } });
  });
});
