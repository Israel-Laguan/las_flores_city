import pg from 'pg';
import { queryOLTP } from '@las-flores/infra';
import type { FullStateRow } from './PlayerStateRepository.js';
import { RUN_CLOCK_JOIN } from './RunClock.js';

export async function getFullState(userId: string): Promise<FullStateRow | null> {
  const result = await queryOLTP<FullStateRow>(
    `SELECT
       ps.user_id          AS id,
       u.username,
       ps.current_location_id,
       clock.time_blocks,
       ps.credits,
       ps.gold_credits,
       ps.current_node_id,
       clock.current_day,
       ps.alignment,
       ps.story_beat,
       COALESCE(ps.flags, '{}') AS flags,
       COALESCE(ps.state, '{}') AS state,
       COALESCE(ps.stats, '{}') AS stats,
       u.last_login,
       u.created_at,
       u.updated_at,
       COALESCE(ue.is_nsfw_unlocked, FALSE) AS is_nsfw_unlocked,
       COALESCE(ue.patreon_tier, 'none')     AS patreon_tier
     FROM users u
     JOIN player_states ps ON ps.user_id = u.id
     LEFT JOIN user_entitlements ue ON u.id = ue.user_id
     ${RUN_CLOCK_JOIN}
     WHERE u.id = $1`,
    [userId]
  );

  if (result.rows.length === 0) return null;
  return result.rows[0];
}

export async function getForChoiceFilter(userId: string): Promise<{
  credits: number; flags: Record<string, boolean>; state: Record<string, string>; stats: Record<string, number>; time_blocks: number;
} | null> {
  const result = await queryOLTP(
    `SELECT ps.credits, clock.time_blocks,
            COALESCE(ps.flags, '{}') AS flags,
            COALESCE(ps.state, '{}') AS state,
            COALESCE(ps.stats, '{}') AS stats
     FROM player_states ps ${RUN_CLOCK_JOIN}
     WHERE ps.user_id = $1`,
    [userId]
  );
  if (result.rows.length === 0) return null;
  return {
    credits: result.rows[0].credits,
    time_blocks: result.rows[0].time_blocks,
    flags: result.rows[0].flags,
    state: result.rows[0].state,
    stats: result.rows[0].stats,
  };
}

export async function getCurrentLocation(userId: string): Promise<{
  current_location_id: string | null;
} | null> {
  const result = await queryOLTP(
    `SELECT current_location_id FROM player_states WHERE user_id = $1`,
    [userId]
  );
  if (result.rows.length === 0) return null;
  return result.rows[0];
}

export async function getDialogueCursor(userId: string): Promise<{
  current_node_id: string | null;
  active_dialogue_id: string | null;
  current_chunk_id: string | null;
  time_blocks: number;
  is_in_simulation: boolean;
  simulation_mystery_id: string | null;
  pinned_tree_revision: number | null;
} | null> {
  const result = await queryOLTP(
    `SELECT
       ps.current_node_id,
       ps.active_dialogue_id,
       clock.time_blocks,
       COALESCE(u.is_in_simulation, FALSE)  AS is_in_simulation,
       u.simulation_mystery_id,
       pds.current_chunk_id,
       pds.pinned_tree_revision
     FROM player_states ps
     JOIN users u ON u.id = ps.user_id
     LEFT JOIN player_dialogue_states pds
       ON pds.user_id = ps.user_id
       AND pds.dialogue_tree_id = ps.active_dialogue_id
     ${RUN_CLOCK_JOIN}
     WHERE u.id = $1`,
    [userId]
  );
  if (result.rows.length === 0) return null;
  return result.rows[0];
}

/**
 * Lock the player's row and read the active dialogue cursor from INSIDE a
 * transaction (`SELECT ... FOR UPDATE`).
 *
 * `/dialogue/start` uses this to decide whether a start is a NEW run (root
 * effects apply) or a mid-dialogue restart (root effects are skipped). Doing
 * that read non-transactionally races: two concurrent first starts would both
 * observe a pre-start cursor and both apply the root stat deltas. Taking the
 * row lock serializes them, so the second transaction blocks until the first
 * commits and then sees the winner's `active_dialogue_id`.
 */
export async function lockDialogueCursor(
  client: pg.PoolClient,
  userId: string
): Promise<{ active_dialogue_id: string | null } | null> {
  const result = await client.query(
    `SELECT active_dialogue_id FROM player_states WHERE user_id = $1 FOR UPDATE`,
    [userId]
  );
  if (result.rows.length === 0) return null;
  return result.rows[0];
}

export async function getBalancesForLedger(userId: string): Promise<{
  credits: number; gold_credits: number;
} | null> {
  const result = await queryOLTP(
    `SELECT credits, gold_credits FROM player_states WHERE user_id = $1`,
    [userId]
  );
  if (result.rows.length === 0) return null;
  return result.rows[0];
}

export async function getBalances(client: pg.PoolClient, userId: string): Promise<{
  credits: number; gold_credits: number;
} | null> {
  const result = await client.query(
    `SELECT credits, gold_credits FROM player_states WHERE user_id = $1 FOR UPDATE`,
    [userId]
  );
  if (result.rows.length === 0) return null;
  return result.rows[0];
}