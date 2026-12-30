// Credits (and their ledger) belong to the run, gold credits to the account. Whoever changes credits has called `lockRun`
// first in the same transaction: that refuses a finished run. These functions do not check again, because the action that
// ends a run is still paid.
import pg from 'pg';
import { RUN_CLOCK_JOIN, currentGameId, lockRun } from './RunClock.js';

type Balances = { credits: number; gold_credits: number };

export async function modifyBalance(
  client: pg.PoolClient,
  userId: string,
  creditsDelta?: number,
  goldDelta?: number
): Promise<Balances> {
  if (creditsDelta !== undefined) {
    await client.query(`UPDATE runtime.games SET credits = credits + $2 WHERE game_id = ${currentGameId('$1')}`, [userId, creditsDelta]);
  }
  if (goldDelta !== undefined) {
    await client.query('UPDATE player_states SET gold_credits = gold_credits + $2, updated_at = NOW() WHERE user_id = $1', [userId, goldDelta]);
  }
  return (await getBalances(client, userId))!;
}

/** Null when there is not enough, or no such player. Unlike the functions above, it locks what it charges. */
export async function chargeCurrency(
  client: pg.PoolClient,
  userId: string,
  currency: 'credits' | 'gold_credits',
  amount: number
): Promise<number | null> {
  if (!(await getBalances(client, userId))) return null;
  if (currency === 'credits') await lockRun(client, userId);
  else await client.query('SELECT 1 FROM player_states WHERE user_id = $1 FOR UPDATE', [userId]);

  const balances = await getBalances(client, userId);
  if (!balances || balances[currency] < amount) return null;
  const after = currency === 'credits'
    ? await modifyBalance(client, userId, -amount)
    : await modifyBalance(client, userId, undefined, -amount);
  return after[currency];
}

export async function getBalances(client: pg.PoolClient, userId: string): Promise<Balances | null> {
  const result = await client.query(
    `SELECT clock.credits, ps.gold_credits FROM player_states ps ${RUN_CLOCK_JOIN} WHERE ps.user_id = $1`,
    [userId]
  );
  return result.rows[0] ?? null;
}

export interface LedgerEntry {
  amount: number;
  currency: 'creds' | 'gold_credits';
  type: string;
  description: string;
  balanceAfter: number;
  referenceType?: string;
  referenceId?: string;
}

/** The only writer of the ledger: credits rows name their run, gold rows do not. */
export async function recordTransaction(client: pg.PoolClient, userId: string, t: LedgerEntry): Promise<void> {
  await client.query(
    `INSERT INTO bank_transactions
       (user_id, amount, currency_type, transaction_type, description, balance_after, reference_type, reference_id, game_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, ${t.currency === 'creds' ? currentGameId('$1') : 'NULL'})`,
    [userId, t.amount, t.currency, t.type, t.description, t.balanceAfter, t.referenceType ?? null, t.referenceId ?? null]
  );
}

/**
 * Claims a dialogue reward: true the first time in this run, or, with `oncePerAccount` (gold, which outlives the run), the
 * first time in any run. `lockRun` makes the player's claims wait for each other.
 */
export async function tryClaimReward(
  client: pg.PoolClient,
  userId: string,
  claim: { key: string; dialogueId: string; nodeId: string; oncePerAccount: boolean }
): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO mission_reward_claims (user_id, claim_key, dialogue_id, node_id, game_id)
     SELECT $1::uuid, $2::varchar, $3::uuid, $4::varchar, ${currentGameId('$1::uuid')}
      WHERE NOT ($5::boolean AND EXISTS (SELECT 1 FROM mission_reward_claims WHERE claim_key = $2::varchar))
     ON CONFLICT (claim_key, game_id) DO NOTHING
     RETURNING id`,
    [userId, claim.key, claim.dialogueId, claim.nodeId, claim.oncePerAccount]
  );
  return result.rows.length > 0;
}
