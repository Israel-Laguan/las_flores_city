import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { DIALOGUE_SCHEMA_VERSION, type DialogueDef } from '@las-flores/api-contracts';
import { applyDialogueChoice } from '@las-flores/api-runtime';
import { PgDialogueProgressRepository, PgGameFlagRepository, PgGameRepository, pgWorldPorts, type QueryFn } from '@las-flores/db';
import { queryOLAP, queryOLTP, withOLTPTransaction } from '@las-flores/infra';
import { lockRun } from '../../src/database/repositories/RunClock.js';
import { generateToken } from '../../src/middleware/auth.js';
import { bankRouter } from '../../src/routes/bank.js';
import { grantDialogueRewards } from '../../src/routes/dialogue-helpers.js';
import { gigsRouter } from '../../src/routes/gigs.js';
import { createRuntimeRouter } from '../../src/routes/runtimeRoutes.js';
import { shopRouter } from '../../src/routes/shop.js';
import { BankService } from '../../src/services/BankService.js';
import { runtimeRewards } from '../../src/services/runtimeRewards.js';
import { readCredits, removeRuns, startRunAt } from '../helpers/runClock.js';

// Money per run: credits, their ledger, gig reputation and reward claims start over with a run; gold and shop items do not.
// Collision avoidance: every id below is random and removed in afterAll. The gig exists only in this file's own gigs.yaml.
const [USER, OTHER, GIG, THEME, BORDER, GOLD_ITEM] = Array.from({ length: 6 }, () => randomUUID());
const app = express();
app.use(express.json());
app.use('/bank', bankRouter);
app.use('/gigs', gigsRouter);
app.use('/shop', shopRouter);
app.use('/runtime', createRuntimeRouter());
let server: Server;

async function call(method: string, url: string, body?: unknown, user = USER) {
  const res = await fetch(`http://localhost:${(server.address() as AddressInfo).port}${url}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${generateToken(user)}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const work = (user = USER) => call('POST', '/gigs/execute', { gigId: GIG }, user);
const buy = (id: string) => call('POST', '/shop/buy', { shop_item_id: id });
const ledger = async () => (await call('GET', '/bank/ledger')).body.data;
const gold = async () => (await queryOLTP('SELECT gold_credits FROM player_states WHERE user_id = $1', [USER])).rows[0].gold_credits;
const reputation = async (gameId: string) => (await queryOLTP('SELECT faction, score FROM runtime.reputations WHERE game_id = $1', [gameId])).rows;
async function nextRun(gameId: string): Promise<string> {
  expect((await call('POST', `/runtime/games/${gameId}/abandon`)).status).toBe(200);
  return (await call('POST', '/runtime/games')).body.data.gameId;
}

const pay = (id: string, currency: 'credits' | 'gold_credits') => ({
  id, type: 'narrator' as const, text: id, is_end: true, effects: { grant_credits: { amount: 40, currency } },
});
const DIALOGUE: DialogueDef = {
  schema_version: DIALOGUE_SCHEMA_VERSION, slug: `run_credits_${USER.slice(0, 8)}`, title: 'd', start_node_id: 'a',
  nodes: {
    a: { id: 'a', type: 'narrator', text: 'a', choices: [
      { id: 'credits', text: 'c', next_node_id: 'credits', time_block_cost: 2 },
      { id: 'gold', text: 'g', next_node_id: 'gold', time_block_cost: 2 },
    ] },
    credits: pay('credits', 'credits'), gold: pay('gold', 'gold_credits'),
  },
};
const choose = (ids: { playerId: string; gameId: string }, choiceId: string) => withOLTPTransaction((client) => {
  const q = client.query.bind(client) as QueryFn;
  return applyDialogueChoice(
    { runs: new PgGameRepository(q), flags: new PgGameFlagRepository(q), progress: new PgDialogueProgressRepository(q), world: pgWorldPorts(q), rewards: runtimeRewards(client, USER) },
    { ...ids, dialogue: DIALOGUE, revisionId: randomUUID(), choiceId, lastDay: 30 });
});
/** The reward of a legacy dialogue node, the way its routes pay it. */
const LEGACY = randomUUID();
const legacyReward = (currency: string) => withOLTPTransaction(async (client) => {
  await lockRun(client, USER);
  return (await grantDialogueRewards(client, USER, LEGACY, `n_${currency}`, { grant_credits: { amount: 30, currency } })).grantedCredits;
});

beforeAll(async () => {
  for (const id of [USER, OTHER]) {
    await queryOLTP(`INSERT INTO users (id, email, username, display_name) VALUES ($1, $2, $3, 'Run Credits')`, [id, `${id}@example.com`, `rm_${id.slice(0, 13)}`]);
    await queryOLTP('INSERT INTO player_states (user_id, credits) VALUES ($1, 100)', [id]);
  }
  await queryOLTP(
    `INSERT INTO shop_items (id, name, description, item_type, price, currency_type, asset_url, is_active) VALUES
       ($1, 'T', '', 'ui_theme', 60, 'credits', 'x', TRUE), ($2, 'B', '', 'avatar_border', 60, 'credits', 'x', TRUE), ($3, 'G', '', 'ui_theme', 60, 'gold_credits', 'x', TRUE)`,
    [THEME, BORDER, GOLD_ITEM]);
  await new Promise<void>((resolve) => { server = app.listen(0, resolve); });

  // The route reads content/gigs/gigs.yaml below the working directory once and keeps it.
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gigs-'));
  await mkdir(path.join(dir, 'content/gigs'), { recursive: true });
  await writeFile(path.join(dir, 'content/gigs/gigs.yaml'), JSON.stringify({
    gigs: [{ id: GIG, title: 'Test gig', description: 'd', time_block_cost: 4, credit_payout: 50, reputation_target: 'dockers', reputation_reward: 3 }],
  }));
  const cwd = jest.spyOn(process, 'cwd').mockReturnValue(dir);
  try {
    expect((await call('GET', '/gigs')).body).toHaveLength(1);
  } finally {
    cwd.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  const users = [USER, OTHER];
  await removeRuns(...users);
  for (const t of ['bank_transactions', 'mission_reward_claims', 'player_inventory', 'player_states']) await queryOLTP(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [users]);
  await queryOLTP('DELETE FROM users WHERE id = ANY($1)', [users]);
  await queryOLTP('DELETE FROM shop_items WHERE id = ANY($1)', [[THEME, BORDER, GOLD_ITEM]]);
  await queryOLAP('DELETE FROM player_events WHERE user_id = ANY($1)', [users]);
});

beforeEach(async () => {
  delete process.env.RUN_DAY_LIMIT_ENABLED;
  for (const t of ['bank_transactions', 'mission_reward_claims', 'player_inventory']) await queryOLTP(`DELETE FROM ${t} WHERE user_id = $1`, [USER]);
  await queryOLTP('UPDATE player_states SET credits = 100, gold_credits = 100 WHERE user_id = $1', [USER]);
});

test('a new run starts with 100 credits, no credit ledger and no reputation; gold and shop items stay', async () => {
  const { gameId: first } = await startRunAt(USER);
  await startRunAt(OTHER);
  await work();
  await work();
  expect((await buy(THEME)).body.data.new_balance).toBe(140);
  expect((await buy(GOLD_ITEM)).body.data.new_balance).toBe(40);
  expect((await ledger()).transactions).toHaveLength(4);

  const second = await nextRun(first);
  const after = await ledger();
  expect(after).toMatchObject({ credits: 100, goldCredits: 40 });
  expect(after.transactions.map((t: any) => [t.amount, t.currencyType])).toEqual([[-60, 'gold_credits']]);
  expect((await buy(THEME)).body.error).toBe('ALREADY_OWNED');

  await work();
  expect([await reputation(first), await reputation(second)]).toEqual([[{ faction: 'dockers', score: 6 }], [{ faction: 'dockers', score: 3 }]]);
  const past = await queryOLTP('SELECT g.credits, (SELECT count(*)::int FROM bank_transactions t WHERE t.game_id = g.game_id) AS rows FROM runtime.games g WHERE game_id = $1', [first]);
  expect(past.rows).toEqual([{ credits: 140, rows: 3 }]);
  expect(await readCredits(OTHER)).toBe(100);
  // What the account had before runs is only a starting point.
  expect((await queryOLTP('SELECT credits FROM player_states WHERE user_id = $1', [USER])).rows[0].credits).toBe(100);
});

test('parallel purchases cannot spend the same credits or gold twice', async () => {
  await startRunAt(USER);
  const both = await Promise.all([buy(THEME), buy(BORDER)]);
  expect(both.map((r) => r.status).sort()).toEqual([200, 402]);
  expect(await readCredits(USER)).toBe(40);
  const same = await Promise.all([buy(GOLD_ITEM), buy(GOLD_ITEM)]);
  expect(same.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(await gold()).toBe(40);
});

test('a finished run neither earns nor spends credits, but its account still takes gold', async () => {
  const { gameId } = await startRunAt(USER);
  await call('POST', `/runtime/games/${gameId}/abandon`);
  for (const r of [await work(), await buy(THEME)]) expect(r).toMatchObject({ status: 409, body: { error: 'run_ended' } });
  await expect(BankService.modifyBalance(USER, 5, 'creds', 'salary', 'x')).rejects.toMatchObject({ code: 'run_ended' });
  await expect(legacyReward('credits')).rejects.toMatchObject({ code: 'run_ended' });
  expect(await ledger()).toMatchObject({ credits: 100, transactions: [] });

  expect(await BankService.modifyBalance(USER, 25, 'gold_credits', 'credit', 'PayPal')).toEqual({ newBalance: 125 });
  expect((await buy(GOLD_ITEM)).status).toBe(200);
  expect(await gold()).toBe(65);
});

describe('dialogue rewards', () => {
  test('legacy: credits once per run and gold once per account, also when asked in parallel', async () => {
    const { gameId } = await startRunAt(USER);
    const many = async (currency: string) => (await Promise.all([1, 2, 3].map(() => legacyReward(currency)))).filter(Boolean).length;
    expect([await many('credits'), await many('gold_credits')]).toEqual([1, 1]);
    await nextRun(gameId);
    expect([await many('credits'), await many('gold_credits')]).toEqual([1, 0]);
    expect([await readCredits(USER), await gold()]).toEqual([130, 130]);
  });

  test('runtime: the same rule', async () => {
    const first = await startRunAt(USER);
    expect((await choose(first, 'credits')).grantedCredits).toHaveLength(1);
    const second = { ...first, gameId: await nextRun(first.gameId) };
    expect((await choose(second, 'credits')).grantedCredits).toHaveLength(1);
    expect([await readCredits(USER), await gold()]).toEqual([140, 100]);
    const third = { ...first, gameId: await nextRun(second.gameId) };
    expect((await choose(third, 'gold')).grantedCredits).toHaveLength(1);
    const fourth = { ...first, gameId: await nextRun(third.gameId) };
    expect((await choose(fourth, 'gold')).grantedCredits).toBeUndefined();
    expect([await readCredits(USER), await gold()]).toEqual([100, 140]);
  });

  test('the choice that ends the run is still paid, into that run', async () => {
    const run = await startRunAt(USER, { day: 30, remaining: 2 });
    await choose(run, 'credits');
    expect((await queryOLTP('SELECT status, credits FROM runtime.games WHERE game_id = $1', [run.gameId])).rows).toEqual([{ status: 'completed', credits: 140 }]);
  });
});
