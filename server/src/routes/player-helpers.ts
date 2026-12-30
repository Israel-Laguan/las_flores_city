import type { PoolClient } from 'pg';
import { RunConflictError } from '@las-flores/api-runtime';
import { queryOLAP, withOLTPTransaction } from '@las-flores/infra';
import { PlayerStateRepository } from '../database/repositories/PlayerStateRepository.js';
import { lockRun, sleepRun } from '../database/repositories/RunClock.js';

export function userStateCacheKey(userId: string): string {
  return `user:state:${userId}`;
}

export async function assemblePlayerState(userId: string) {
  const row = await PlayerStateRepository.getFullState(userId);
  if (!row) return null;

  return {
    userId: row.id,
    username: row.username,
    gameId: row.game_id,
    locationId: row.current_location_id,
    timeBlocks: row.time_blocks,
    credits: row.credits,
    goldCredits: row.gold_credits,
    currentNodeId: row.current_node_id,
    currentDay: row.current_day,
    alignment: row.alignment || 'neutral',
    storyBeat: row.story_beat || 'prologue',
    flags: row.flags || {},
    state: row.state || {},
    stats: row.stats || {},
    lastLogin: row.last_login,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    isNsfwUnlocked: row.is_nsfw_unlocked,
    patreonTier: row.patreon_tier,
  };
}

export const MOVEMENT_TB_COST = 1;

export type MoveResult =
  | { success: true; from_location_id: string; to_location_id: string; tb_cost: number; time_blocks_remaining: number }
  | { success: false; error: 'already_here' | 'exhausted' };

async function getTravelCost(client: PoolClient, fromLocationId: string, toLocationId: string): Promise<number> {
  const result = await client.query(
    `SELECT sqrt(pow(fd.x - td.x, 2) + pow(fd.y - td.y, 2)) as distance
     FROM scenes fs
     JOIN districts fd ON fs.district_id = fd.id
     JOIN scenes ts ON ts.id = $2
     JOIN districts td ON ts.district_id = td.id
     WHERE fs.id = $1`,
    [fromLocationId, toLocationId]
  );
  const dist = parseFloat(result.rows[0]?.distance || '0');
  if (result.rows.length === 0 || isNaN(dist)) return MOVEMENT_TB_COST;
  if (dist === 0) return 0;
  return Math.floor(dist / 2) + 1;
}

export async function performMoveTransaction(
  userId: string,
  targetLocationId: string
): Promise<MoveResult> {
  return withOLTPTransaction(async (client) => {
    const run = await lockRun(client, userId);
    let tbCost = run.locationId === targetLocationId
      ? 0
      : await getTravelCost(client, run.locationId, targetLocationId);
    // The way home is always open: without it a player who is out of time could neither travel nor sleep.
    if (tbCost > run.remaining && await isSleepLocation(client, targetLocationId)) tbCost = run.remaining;

    return PlayerStateRepository.move(client, userId, targetLocationId, tbCost);
  });
}

async function isSleepLocation(client: PoolClient, sceneId: string): Promise<boolean> {
  const { rows } = await client.query('SELECT metadata FROM scenes WHERE id = $1', [sceneId]);
  return !!rows[0]?.metadata?.is_sleep_location;
}

export async function emitMoveAnalytics(
  userId: string,
  result: { from_location_id: string; to_location_id: string; tb_cost: number }
): Promise<void> {
  try {
    await queryOLAP(
      `INSERT INTO player_events (id, user_id, event_type, event_data, time_blocks_cost)
       VALUES (gen_random_uuid(), $1, 'move', $2, $3)`,
      [
        userId,
        JSON.stringify({
          from_location_id: result.from_location_id,
          to_location_id: result.to_location_id,
        }),
        result.tb_cost,
      ]
    );
  } catch (eventError) {
    console.error('Failed to emit move event to OLAP:', eventError);
  }
}

export const RENT_AMOUNT = 10;

export type SleepResult = {
  time_blocks: number;
  credits: number;
  current_day: number;
  credits_deducted: number;
  previous_day: number;
  rent_paid: boolean;
  overdraft: boolean;
  /** This night was already slept: the answer to a retry. Nothing was charged now. */
  already_slept?: true;
  /** That was the run's last day: the run is over, there is no next day and no rent. */
  run_ended?: true;
};

/** 'day_mismatch' when `day` is neither the current day nor the one just slept through. Throws when `gameId` is a past run. */
export async function performSleepTransaction(
  userId: string,
  day: number,
  gameId?: string | null
): Promise<SleepResult | 'not_sleep_location' | 'day_mismatch'> {
  return withOLTPTransaction(async (client) => {
    const run = await lockRun(client, userId);
    // Only one run is active, so a request for another one is a late retry from a run that is over.
    if (gameId && gameId !== run.gameId) throw new RunConflictError('run_ended', gameId);
    if (!(await isSleepLocation(client, run.locationId))) return 'not_sleep_location';
    if (day !== run.day && day !== run.day - 1) return 'day_mismatch';

    const slept = day === run.day ? await sleepRun(client, run) : undefined;
    if (slept && !slept.runEnded) {
      const credits = await PlayerStateRepository.chargeRent(client, userId, RENT_AMOUNT);
      await PlayerStateRepository.recordTransaction(client, userId, {
        amount: RENT_AMOUNT, currency: 'creds', type: 'debit', description: 'Daily Rent - Nakamura & Morgan LTD', balanceAfter: credits, referenceType: 'rent',
      });
    }

    const { credits } = (await PlayerStateRepository.getBalances(client, userId))!;
    return {
      time_blocks: slept?.remaining ?? run.remaining,
      credits,
      current_day: slept?.day ?? run.day,
      credits_deducted: slept?.runEnded ? 0 : RENT_AMOUNT,
      previous_day: day,
      rent_paid: !slept?.runEnded,
      overdraft: credits < 0,
      ...(slept ? {} : { already_slept: true as const }),
      ...(slept?.runEnded ? { run_ended: true as const } : {}),
    };
  });
}

export async function emitSleepAnalytics(
  userId: string,
  result: SleepResult
): Promise<void> {
  try {
    await queryOLAP(
      `INSERT INTO player_events (id, user_id, event_type, event_data, time_blocks_cost)
       VALUES (gen_random_uuid(), $1, 'sleep', $2, 0)`,
      [
        userId,
        JSON.stringify({
          completed_day: result.previous_day,
          credits_deducted: result.credits_deducted,
          new_day: result.current_day,
          overdraft: result.overdraft,
        }),
      ]
    );
  } catch (eventError) {
    console.error('Failed to emit sleep event to OLAP:', eventError);
  }
}
