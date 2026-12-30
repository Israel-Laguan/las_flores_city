import pg from 'pg';
import { validateWritableFlagSlug } from '@las-flores/api-contracts';
import { queryOLTP } from '@las-flores/infra';
import { RELATIONSHIP_STAT_PREFIXES } from '@las-flores/shared';
import { modifyBalance } from './PlayerStateRepository.write.currency.js';
import { currentGameId, lockRun, setRunLocation, spendRunTime } from './RunClock.js';

export { spendRunTime as spendTimeBlocks } from './RunClock.js';

export type MoveResultOk = {
  success: true;
  from_location_id: string;
  to_location_id: string;
  tb_cost: number;
  time_blocks_remaining: number;
};

export type MoveResultFail = {
  success: false;
  error: 'already_here' | 'exhausted';
};

export type MoveResultType = MoveResultOk | MoveResultFail;

export { modifyBalance, chargeCurrency, getBalances, recordTransaction } from './PlayerStateRepository.write.currency.js';
export { setDialogueChunkCursor, initDialogueChunkState } from './PlayerStateRepository.write.dialogue.js';

export async function spendTimeBlocksWithLocation(
  client: pg.PoolClient,
  userId: string,
  amount: number
): Promise<{ time_blocks: number; current_location_id: string } | null> {
  const { locationId } = await lockRun(client, userId);
  const spend = await spendRunTime(client, userId, amount);
  return spend.success ? { time_blocks: spend.remaining, current_location_id: locationId } : null;
}

export async function setDialogueCursor(
  client: pg.PoolClient,
  userId: string,
  nodeId: string | null,
  dialogueId: string | null
): Promise<void> {
  await client.query(
    `UPDATE player_states
       SET current_node_id = $1, active_dialogue_id = $2, updated_at = NOW()
     WHERE user_id = $3`,
    [nodeId, dialogueId, userId]
  );
}

export async function clearDialogueAndSimulation(
  client: pg.PoolClient,
  userId: string
): Promise<void> {
  await client.query(
    `UPDATE player_states
       SET current_node_id = NULL, active_dialogue_id = NULL, updated_at = NOW()
     WHERE user_id = $1`,
    [userId]
  );
  await client.query(
    `UPDATE users
       SET is_in_simulation = FALSE, simulation_mystery_id = NULL
     WHERE id = $1`,
    [userId]
  );
}

export async function move(
  client: pg.PoolClient,
  userId: string,
  targetLocationId: string,
  tbCost: number
): Promise<MoveResultType> {
  const run = await lockRun(client, userId);
  const fromLocationId = run.locationId;
  if (fromLocationId === targetLocationId) {
    return { success: false, error: 'already_here' };
  }
  const spend = await spendRunTime(client, userId, tbCost);
  if (!spend.success) {
    return { success: false, error: 'exhausted' };
  }

  await setRunLocation(client, run, targetLocationId);

  return {
    success: true,
    from_location_id: fromLocationId,
    to_location_id: targetLocationId,
    tb_cost: tbCost,
    time_blocks_remaining: spend.remaining,
  };
}

/** Rent is always charged, into the red if need be. Waking up also leaves any open dialogue. */
export async function chargeRent(
  client: pg.PoolClient,
  userId: string,
  rentAmount: number
): Promise<number> {
  await client.query('UPDATE player_states SET current_node_id = NULL, updated_at = NOW() WHERE user_id = $1', [userId]);
  return (await modifyBalance(client, userId, -rentAmount)).credits;
}

// Alignment, story beat, state, stats and flags belong to the run. Call these in the transaction that locked the run
// (lockRun): they do not check it again, because the action that ends a run still finishes.
export async function setStoryBeat(
  client: pg.PoolClient,
  userId: string,
  beat: string
): Promise<void> {
  await client.query(`UPDATE runtime.games SET story_beat = $2 WHERE game_id = ${currentGameId('$1')}`, [userId, beat]);
}

export async function setAlignment(
  client: pg.PoolClient,
  userId: string,
  alignment: string
): Promise<void> {
  await client.query(`UPDATE runtime.games SET alignment = $2 WHERE game_id = ${currentGameId('$1')}`, [userId, alignment]);
}

export async function enterSimulation(
  client: pg.PoolClient,
  userId: string,
  nodeId: string,
  dialogueId: string,
  mysteryId: string
): Promise<void> {
  await client.query(
    `UPDATE player_states
       SET current_node_id = $1, active_dialogue_id = $2, updated_at = NOW()
     WHERE user_id = $3`,
    [nodeId, dialogueId, userId]
  );
  await client.query(
    `UPDATE users
       SET is_in_simulation = TRUE, simulation_mystery_id = $1
     WHERE id = $2`,
    [mysteryId, userId]
  );
}

/**
 * Sets the flags that are `true`, for the rest of the run. A `false` is ignored, as in runtime dialogue: a flag is never
 * taken back, and gates treat `false` like a flag that was never set.
 */
export async function mergeFlags(
  client: pg.PoolClient,
  userId: string,
  flags: Record<string, boolean>
): Promise<void> {
  const slugs = Object.keys(flags).filter((slug) => flags[slug]);
  if (slugs.length === 0) return;
  slugs.forEach(validateWritableFlagSlug);
  // shortcut: a listed romance ending set here does not end the run yet, because this path's client has no ending prompt;
  // runtime dialogue records it, and replaces this path in Phase 2, step 7.
  await client.query(
    `INSERT INTO runtime.game_flags (player_id, game_id, flag_slug)
     SELECT g.player_id, g.game_id, slug FROM runtime.games g, unnest($2::text[]) slug WHERE g.game_id = ${currentGameId('$1')}
     ON CONFLICT DO NOTHING`,
    [userId, slugs]
  );
}

/**
 * Overwrite-merge categorical story variables (string values): the right-hand value wins per key.
 * e.g. state_set: { sofia_status: "romanced" } overwrites any prior
 * sofia_status, leaving other state keys untouched.
 */
export async function mergeState(
  client: pg.PoolClient,
  userId: string,
  state: Record<string, string>
): Promise<void> {
  await client.query(
    `UPDATE runtime.games SET state = state || $2::jsonb WHERE game_id = ${currentGameId('$1')}`,
    [userId, JSON.stringify(state)]
  );
}

export async function createForNewUser(
  userId: string,
  startLocationId: string
): Promise<void> {
  await queryOLTP(
    `INSERT INTO player_states (user_id, current_location_id, time_blocks, credits, gold_credits, current_day)
     VALUES ($1, $2, 48, 100, 0, 1)`,
    [userId, startLocationId]
  );
}

/** Per-dimension bounds for relationship stats. */
const RELATIONSHIP_BOUNDS: Record<string, { min: number; max: number }> = {
  trust: { min: -100, max: 100 },
  familiarity: { min: 0, max: 100 },
  alignment: { min: -100, max: 100 },
  tension: { min: 0, max: 100 },
  debt: { min: -100, max: 100 },
  visibility: { min: 0, max: 100 },
};

/**
 * Atomically merge stat deltas with per-dimension clamping in one UPDATE.
 *
 * Composes all stat-key changes into a SINGLE nested `jsonb_set`
 * expression so the UPDATE assigns the `stats` column exactly once.
 * PostgreSQL rejects multiple assignments to the same target column
 * in one UPDATE (`ERROR: multiple assignments to "stats" column`),
 * which the previous `setClauses.join(', ')` approach triggered
 * whenever an effect carried two or more stat keys.
 *
 * Each `stats->>'key'` reference reads the pre-update column value
 * (PostgreSQL evaluates every SET expression against the original
 * row), so every delta is applied to the original stat — preserving
 * the additive-merge semantics.
 */
export async function mergeStatsClamped(
  client: pg.PoolClient,
  userId: string,
  stats: Record<string, number>
): Promise<void> {
  const entries = Object.entries(stats);
  if (entries.length === 0) return;

  const params: any[] = [userId];
  let i = 2;
  // Build one nested jsonb_set chain: the outermost call is the only
  // `stats =` assignment in the generated UPDATE.
  let expr = 'stats';
  for (const [key, delta] of entries) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) {
      throw new Error(`Unsafe stat key rejected: ${key}`);
    }
    let bounds: { min: number; max: number } | null = null;
    for (const prefix of RELATIONSHIP_STAT_PREFIXES) {
      if (key.startsWith(prefix)) {
        const dim = key.slice(prefix.length);
        bounds = RELATIONSHIP_BOUNDS[dim] ?? null;
        break;
      }
    }
    if (bounds) {
      expr = `jsonb_set(${expr}, '{${key}}', to_jsonb(GREATEST(LEAST(COALESCE((stats->>'${key}')::numeric, 0) + $${i}::numeric, ${bounds.max}), ${bounds.min})::numeric))`;
    } else {
      expr = `jsonb_set(${expr}, '{${key}}', to_jsonb(COALESCE((stats->>'${key}')::numeric, 0) + $${i}::numeric))`;
    }
    params.push(delta);
    i++;
  }

  await client.query(
    `UPDATE runtime.games SET stats = ${expr} WHERE game_id = ${currentGameId('$1')}`,
    params
  );
}
