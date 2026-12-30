import { afterAll, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { DIALOGUE_SCHEMA_VERSION, type DialogueDef } from '@las-flores/api-contracts';
import { applyDialogueChoice } from '@las-flores/api-runtime';
import { PgDialogueProgressRepository, PgGameFlagRepository, PgGameRepository, pgWorldPorts, type QueryFn } from '@las-flores/db';
import { deleteCache, queryOLTP, withOLTPTransaction } from '@las-flores/infra';
import { PlayerStateRepository } from '../../src/database/repositories/PlayerStateRepository.js';
import { lockRun } from '../../src/database/repositories/RunClock.js';
import { generateToken } from '../../src/middleware/auth.js';
import { applyEffects } from '../../src/routes/dialogue-helpers.js';
import { playerRouter } from '../../src/routes/player.js';
import { createRuntimeRouter } from '../../src/routes/runtimeRoutes.js';
import { runtimeRewards } from '../../src/services/runtimeRewards.js';
import { readStory, removeRuns, startRunAt } from '../helpers/runClock.js';

// Alignment, story beat, state, stats and flags belong to the run, and legacy and runtime dialogue share them.
// Collision avoidance: the user id is random and removed in afterAll.
const USER = randomUUID();
const NEW_STORY = { alignment: 'neutral', story_beat: 'prologue', flags: {}, state: {}, stats: {} };

const app = express();
app.use(express.json());
app.use('/player', playerRouter);
app.use('/runtime', createRuntimeRouter());
let server: Server;

async function call(method: string, path: string) {
  const res = await fetch(`http://localhost:${(server.address() as AddressInfo).port}${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${generateToken(USER)}` },
  });
  return { status: res.status, body: (await res.json()) as any };
}
/** What a legacy dialogue does with the effects of a node. */
const legacy = (effects: object, alignment?: string) => withOLTPTransaction(async (client) => {
  await lockRun(client, USER);
  await applyEffects(client, USER, effects);
  if (alignment) await PlayerStateRepository.setAlignment(client, USER, alignment);
});

const DIALOGUE: DialogueDef = {
  schema_version: DIALOGUE_SCHEMA_VERSION, slug: `run_story_${USER.slice(0, 8)}`, title: 'd', start_node_id: 'a',
  requires: [{ flag: 'met_vera' }, { state: { act: 'one' } }],
  nodes: {
    a: { id: 'a', type: 'narrator', text: 'a', choices: [
      { id: 'go', text: 'g', next_node_id: 'b', requires: [{ stats: { trust: { min: 3 } } }] },
    ] },
    b: { id: 'b', type: 'narrator', text: 'b', is_end: true, effects: { flag_set: { went: true }, state_set: { act: 'two' }, stat_set: { trust: 2 }, story_beat: 'act2' } },
  },
} as DialogueDef;
const choose = (ids: { playerId: string; gameId: string }) => withOLTPTransaction((client) => {
  const q = client.query.bind(client) as QueryFn;
  return applyDialogueChoice(
    { runs: new PgGameRepository(q), flags: new PgGameFlagRepository(q), progress: new PgDialogueProgressRepository(q), world: pgWorldPorts(q), rewards: runtimeRewards(client, USER) },
    { ...ids, dialogue: DIALOGUE, revisionId: randomUUID(), choiceId: 'go' });
});

beforeAll(async () => {
  await queryOLTP(`INSERT INTO users (id, email, username, display_name) VALUES ($1, $2, $3, 'Run Story')`, [USER, `${USER}@example.com`, `rst_${USER.slice(0, 8)}`]);
  // Old account values, with an ending any player could have set: a first run must not pick them up.
  await queryOLTP(
    `INSERT INTO player_states (user_id, alignment, story_beat, flags, state, stats)
     VALUES ($1, 'fugitive', 'act9', '{"camila_santander_ending_lover": true}', '{"act": "nine"}', '{"trust": 90}')`, [USER]);
  await new Promise<void>((resolve) => { server = app.listen(0, resolve); });
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await removeRuns(USER);
  await queryOLTP('DELETE FROM player_states WHERE user_id = $1', [USER]);
  await queryOLTP('DELETE FROM users WHERE id = $1', [USER]);
});

beforeEach(() => deleteCache(`user:state:${USER}`));

test('a finished run keeps its story and refuses changes; the next one starts a new story', async () => {
  const { gameId } = await startRunAt(USER);
  expect(await readStory(USER)).toEqual(NEW_STORY);
  await legacy({ flag_set: { met_vera: true, undone: false }, state_set: { act: 'one' }, stat_set: { trust: 3 }, story_beat: 'act1' }, 'loyalist');
  await legacy({ flag_set: { met_vera: false }, state_set: { mood: 'calm' }, stat_set: { trust: 1, adeyemi_trust: 250 } });
  const told = { alignment: 'loyalist', story_beat: 'act1', flags: { met_vera: true }, state: { act: 'one', mood: 'calm' }, stats: { trust: 4, adeyemi_trust: 100 } };
  expect(await readStory(USER)).toEqual(told);
  const shown = async () => (await call('GET', '/player/state')).body.data;
  expect(await shown()).toMatchObject({ alignment: 'loyalist', storyBeat: 'act1', flags: told.flags, state: told.state, stats: told.stats });

  expect((await call('POST', `/runtime/games/${gameId}/abandon`)).status).toBe(200);
  expect(await readStory(USER)).toEqual(told);
  await expect(legacy({ flag_set: { late: true } })).rejects.toMatchObject({ code: 'run_ended' });

  expect((await call('POST', '/runtime/games')).status).toBe(201);
  expect(await readStory(USER)).toEqual(NEW_STORY);
  expect(await shown()).toMatchObject({ alignment: 'neutral', storyBeat: 'prologue', flags: {}, state: {}, stats: {} });
  expect((await queryOLTP('SELECT story_beat, state FROM runtime.games WHERE game_id = $1', [gameId])).rows).toEqual([{ story_beat: 'act1', state: told.state }]);
});

test('runtime dialogue reads what legacy dialogue wrote, and the other way round', async () => {
  const ids = await startRunAt(USER);
  await expect(choose(ids)).rejects.toMatchObject({ code: 'dialogue_unavailable' });
  await legacy({ flag_set: { met_vera: true }, state_set: { act: 'one', mood: 'calm' }, stat_set: { trust: 3 } }, 'fugitive');
  await choose(ids);
  await legacy({ stat_set: { trust: 1 } });
  expect(await readStory(USER)).toEqual({ alignment: 'fugitive', story_beat: 'act2', flags: { met_vera: true, went: true }, state: { act: 'two', mood: 'calm' }, stats: { trust: 6 } });
});

test('a dialogue left open does not go on in the next run, and ending the old run again leaves the new one alone', async () => {
  const openNode = async () => (await queryOLTP('SELECT current_node_id FROM player_states WHERE user_id = $1', [USER])).rows[0].current_node_id;
  const open = (node: string) => queryOLTP('UPDATE player_states SET current_node_id = $2 WHERE user_id = $1', [USER, node]);
  const { gameId } = await startRunAt(USER);
  await open('old');
  expect((await call('POST', '/runtime/games')).status).toBe(409);
  expect(await openNode()).toBe('old');
  await call('POST', `/runtime/games/${gameId}/abandon`);

  const cleanup = jest.spyOn(PlayerStateRepository, 'clearDialogueAndSimulation').mockRejectedValueOnce(new Error('connection lost'));
  const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  expect((await call('POST', '/runtime/games')).status).toBe(500);
  cleanup.mockRestore();
  log.mockRestore();
  expect((await call('POST', '/runtime/games')).status).toBe(201); // the failed start left no run behind
  expect(await openNode()).toBeNull();

  await open('new');
  expect((await call('POST', `/runtime/games/${gameId}/abandon`)).status).toBe(200);
  expect(await openNode()).toBe('new');
});

test('a reserved canon flag is refused, and nothing of the choice is kept', async () => {
  await startRunAt(USER);
  await expect(legacy({ flag_set: { canon_camila_santander_committed: true }, story_beat: 'act1' })).rejects.toThrow(/canon_/);
  expect(await readStory(USER)).toEqual(NEW_STORY);
});
