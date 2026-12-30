// The game clock, the player's location, their credits and their story (alignment, beat, state, stats, flags) belong to the
// run. Everything in the server that reads or spends time, or moves the player, goes through this file; money and story
// are written by PlayerStateRepository.
// It speaks blocks REMAINING, like the API; the run stores blocks used. player_states.time_blocks, current_day,
// current_location_id and credits are what a player had before runs owned them: read only to start the first run, never
// written. The story columns there are not read at all: migration 120 copied them, and a first run starts a new story.
import {
  DEFAULT_BLOCKS_PER_DAY, LAST_RUN_DAY, endIfLastDayIsOver, remainingBlocks, sleepInRun, spendTime,
} from '@las-flores/api-runtime';
import { PgGameRepository, PgPlayerIdentityBridge, pgWorldPorts, type QueryFn } from '@las-flores/db';
import type pg from 'pg';

/** Where every run starts: the Welcome Center (content/scenes/welcome_center). */
export const START_LOCATION_ID = '550e8400-e29b-41d4-a716-446655440002';

/** The active run, or the one that ended last: a finished run stays readable. `userId` is a SQL expression. */
const currentRun = (userId: string): string => `
  SELECT g.player_id, g.game_id, g.current_day, g.time_blocks, g.credits, g.alignment, g.story_beat, g.state, g.stats,
         COALESCE(g.location_id, '${START_LOCATION_ID}') AS location_id
    FROM identity.legacy_user_map m JOIN runtime.games g ON g.player_id = m.player_id
   WHERE m.user_id = ${userId}
   ORDER BY (g.status = 'active') DESC, g.ended_at DESC, g.created_at DESC LIMIT 1`;

/** SQL: the id of that run. After `lockRun` in the same transaction it is the locked run, also once the run has ended. */
export const currentGameId = (userId: string): string => `(SELECT r.game_id FROM (${currentRun(userId)}) r)`;

/**
 * SQL: adds `clock(game_id, current_day, time_blocks, location_id, credits, alignment, story_beat, state, stats, flags)`,
 * with blocks remaining and the set flags as `{flag: true}`, to a query over `player_states ps`.
 * Lock such a query with FOR UPDATE OF ps.
 */
export const RUN_CLOCK_JOIN = `CROSS JOIN LATERAL (
  SELECT run.game_id, COALESCE(run.current_day, ps.current_day) AS current_day,
         COALESCE(${DEFAULT_BLOCKS_PER_DAY} - run.time_blocks, ps.time_blocks) AS time_blocks,
         COALESCE(run.location_id, ps.current_location_id) AS location_id,
         COALESCE(run.credits, ps.credits) AS credits,
         COALESCE(run.alignment, 'neutral') AS alignment, COALESCE(run.story_beat, 'prologue') AS story_beat,
         COALESCE(run.state, '{}'::jsonb) AS state, COALESCE(run.stats, '{}'::jsonb) AS stats,
         (SELECT COALESCE(jsonb_object_agg(f.flag_slug, TRUE), '{}'::jsonb) FROM runtime.game_flags f
           WHERE f.player_id = run.player_id AND f.game_id = run.game_id) AS flags
    FROM (VALUES (1)) always(one) LEFT JOIN LATERAL (${currentRun('ps.user_id')}) run ON TRUE) clock`;

/** Day 30 ends a run only when this is on. Off until every per-run fact has moved into the run (Phase 2, last step). */
export const lastRunDay = (): number | undefined => (process.env.RUN_DAY_LIMIT_ENABLED === 'true' ? LAST_RUN_DAY : undefined);

export interface PlayableRun { playerId: string; gameId: string; day: number; remaining: number; locationId: string }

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
  const now = (await find())!; // read again: it may have changed while this waited for the lock
  return {
    playerId: run.player_id, gameId: run.game_id, locationId: now.location_id,
    day: now.current_day, remaining: DEFAULT_BLOCKS_PER_DAY - now.time_blocks,
  };
}

async function startFirstRun(q: QueryFn, userId: string): Promise<void> {
  if ((await q('SELECT 1 FROM player_states WHERE user_id = $1', [userId])).rows.length === 0) return;
  // On this transaction, not the bridge's own: a second pooled connection per write could exhaust the pool.
  const playerId = await new PgPlayerIdentityBridge((fn) => fn(q)).resolvePlayerId(userId);
  await q(
    `INSERT INTO runtime.games (player_id, current_day, time_blocks, location_id, credits)
     SELECT $1, GREATEST(ps.current_day, 1), ${DEFAULT_BLOCKS_PER_DAY} - ps.time_blocks, ps.current_location_id, ps.credits
       FROM player_states ps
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

/** Call it in the transaction that locked the run. A trip that ends the run still arrives, so this does not check. */
export async function setRunLocation(client: pg.PoolClient, run: PlayableRun, locationId: string): Promise<void> {
  await client.query('UPDATE runtime.games SET location_id = $2 WHERE game_id = $1', [run.gameId, locationId]);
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
