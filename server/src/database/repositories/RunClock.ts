// The game clock belongs to the player's run (runtime.games). Everything in the server that reads or spends time goes
// through this file. It speaks blocks REMAINING, like the API; the run stores blocks used. player_states.time_blocks and
// current_day are what a player had before runs owned the clock: read only to start the first run, never written.
import {
  DEFAULT_BLOCKS_PER_DAY, LAST_RUN_DAY, endIfLastDayIsOver, remainingBlocks, sleepInRun, spendTime,
} from '@las-flores/api-runtime';
import { PgGameRepository, PgPlayerIdentityBridge, pgWorldPorts, type QueryFn } from '@las-flores/db';
import type pg from 'pg';

/** The active run, or the latest one: a finished run stays readable. `userId` is a SQL expression. */
const currentRun = (userId: string): string => `
  SELECT g.player_id, g.game_id, g.current_day, g.time_blocks
    FROM identity.legacy_user_map m JOIN runtime.games g ON g.player_id = m.player_id
   WHERE m.user_id = ${userId}
   ORDER BY (g.status = 'active') DESC, g.created_at DESC LIMIT 1`;

/**
 * SQL: adds `clock(current_day, time_blocks)`, with blocks remaining, to a query over `player_states ps`. Lock such a
 * query with FOR UPDATE OF ps.
 */
export const RUN_CLOCK_JOIN = `CROSS JOIN LATERAL (
  SELECT COALESCE(run.current_day, ps.current_day) AS current_day,
         COALESCE(${DEFAULT_BLOCKS_PER_DAY} - run.time_blocks, ps.time_blocks) AS time_blocks
    FROM (VALUES (1)) always(one) LEFT JOIN LATERAL (${currentRun('ps.user_id')}) run ON TRUE) clock`;

/** Day 30 ends a run only when this is on. Off until every per-run fact has moved into the run (Phase 2, last step). */
export const lastRunDay = (): number | undefined => (process.env.RUN_DAY_LIMIT_ENABLED === 'true' ? LAST_RUN_DAY : undefined);

export interface PlayableRun { playerId: string; gameId: string; day: number; remaining: number }

/**
 * Locks the player's run until the transaction ends. Every gameplay write calls this before it locks anything else, so
 * two writes cannot wait for each other. Starts the first run of a player who has none. Throws RunConflictError when the
 * run is over.
 */
export async function lockRun(client: pg.PoolClient, userId: string): Promise<PlayableRun> {
  const q = client.query.bind(client) as QueryFn;
  const find = async () => (await q(currentRun('$1'), [userId])).rows[0];
  const run = (await find()) ?? (await startFirstRun(q, userId), await find());
  if (!run) throw new Error('Player not found');
  await new PgGameRepository(q).assertPlayable(run.player_id, run.game_id);
  const clock = await pgWorldPorts(q).clock.get(run.game_id);
  return { playerId: run.player_id, gameId: run.game_id, day: clock.day, remaining: remainingBlocks(clock) };
}

async function startFirstRun(q: QueryFn, userId: string): Promise<void> {
  if ((await q('SELECT 1 FROM player_states WHERE user_id = $1', [userId])).rows.length === 0) return;
  // On this transaction, not the bridge's own: a second pooled connection per write could exhaust the pool.
  const playerId = await new PgPlayerIdentityBridge((fn) => fn(q)).resolvePlayerId(userId);
  await q(
    `INSERT INTO runtime.games (player_id, current_day, time_blocks)
     SELECT $1, GREATEST(ps.current_day, 1), ${DEFAULT_BLOCKS_PER_DAY} - ps.time_blocks FROM player_states ps
      WHERE ps.user_id = $2 AND NOT EXISTS (SELECT 1 FROM runtime.games g WHERE g.player_id = $1)
     ON CONFLICT (player_id) WHERE status = 'active' DO NOTHING`,
    [playerId, userId],
  );
}

/** Spends time of today; refused when not enough is left. Spending the last block of the last day ends the run. */
export async function spendRunTime(
  client: pg.PoolClient, userId: string, amount: number,
): Promise<{ success: true; remaining: number } | { success: false }> {
  const run = await lockRun(client, userId);
  const q = client.query.bind(client) as QueryFn;
  const { clock } = pgWorldPorts(q);
  const now = await spendTime({ clock }, run.gameId, amount);
  if (!now) return { success: false };
  await endIfLastDayIsOver(new PgGameRepository(q), clock, run.playerId, run.gameId, lastRunDay());
  return { success: true, remaining: remainingBlocks(now) };
}

/** Starts the next day, or ends the run after its last one. The caller charges the rent. */
export async function sleepRun(
  client: pg.PoolClient, run: PlayableRun,
): Promise<{ day: number; remaining: number; runEnded: boolean }> {
  const q = client.query.bind(client) as QueryFn;
  const { clock, runEnded } = await sleepInRun(
    { runs: new PgGameRepository(q), world: pgWorldPorts(q) }, run.playerId, run.gameId, lastRunDay());
  return { day: clock.day, remaining: remainingBlocks(clock), runEnded };
}
