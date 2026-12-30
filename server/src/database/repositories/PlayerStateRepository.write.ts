import pg from 'pg';
import { queryOLTP } from '@las-flores/infra';
import { RELATIONSHIP_STAT_PREFIXES } from '@las-flores/shared';
import { lockRun, spendRunTime } from './RunClock.js';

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

export { modifyBalance, chargeCurrency, getBalances } from './PlayerStateRepository.write.currency.js';
export { setDialogueChunkCursor, initDialogueChunkState } from './PlayerStateRepository.write.dialogue.js';

export async function spendTimeBlocksWithLocation(
  client: pg.PoolClient,
  userId: string,
  amount: number
): Promise<{ time_blocks: number; current_location_id: string | null } | null> {
  const spend = await spendRunTime(client, userId, amount);
  if (!spend.success) return null;
  const { rows } = await client.query('SELECT current_location_id FROM player_states WHERE user_id = $1', [userId]);
  return { time_blocks: spend.remaining, current_location_id: rows[0]?.current_location_id ?? null };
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
  await lockRun(client, userId);
  const lockResult = await client.query(
    `SELECT current_location_id FROM player_states WHERE user_id = $1 FOR UPDATE`,
    [userId]
  );
  const fromLocationId = lockResult.rows[0].current_location_id;
  if (fromLocationId === targetLocationId) {
    return { success: false, error: 'already_here' };
  }
  const spend = await spendRunTime(client, userId, tbCost);
  if (!spend.success) {
    return { success: false, error: 'exhausted' };
  }

  await client.query(
    `UPDATE player_states SET current_location_id = $1, updated_at = NOW() WHERE user_id = $2`,
    [targetLocationId, userId]
  );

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
  const { rows } = await client.query(
    `UPDATE player_states
       SET current_node_id = NULL, credits = credits - $1, updated_at = NOW()
     WHERE user_id = $2 RETURNING credits`,
    [rentAmount, userId]
  );
  return rows[0].credits;
}

export async function setStoryBeat(
  client: pg.PoolClient,
  userId: string,
  beat: string
): Promise<void> {
  await client.query(
    `UPDATE player_states SET story_beat = $1, updated_at = NOW()
     WHERE user_id = $2`,
    [beat, userId]
  );
}

export async function setAlignment(
  client: pg.PoolClient,
  userId: string,
  alignment: string
): Promise<void> {
  await client.query(
    `UPDATE player_states SET alignment = $1, updated_at = NOW()
     WHERE user_id = $2`,
    [alignment, userId]
  );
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

export async function mergeFlags(
  client: pg.PoolClient,
  userId: string,
  flags: Record<string, boolean>
): Promise<void> {
  await client.query(
    `UPDATE player_states SET flags = COALESCE(flags, '{}'::jsonb) || $1, updated_at = NOW()
     WHERE user_id = $2`,
    [JSON.stringify(flags), userId]
  );
}

/**
 * Overwrite-merge categorical story variables (string values).
 * Mirrors `mergeFlags` semantics: right-hand value wins per key.
 * e.g. state_set: { sofia_status: "romanced" } overwrites any prior
 * sofia_status, leaving other state keys untouched.
 */
export async function mergeState(
  client: pg.PoolClient,
  userId: string,
  state: Record<string, string>
): Promise<void> {
  await client.query(
    `UPDATE player_states SET state = COALESCE(state, '{}'::jsonb) || $1, updated_at = NOW()
     WHERE user_id = $2`,
    [JSON.stringify(state), userId]
  );
}

/**
 * Additive-merge numeric stats. Unlike `mergeFlags`/`mergeState`
 * (which overwrite), stats accumulate: for each key in `stats`,
 * the stored value becomes `coalesce(existing, 0) + delta`.
 * e.g. stat_set: { sofia_trust: 10 } applied twice yields 20.
 *
 * This is the one place the established `flags || $1` overwrite
 * pattern does NOT suffice, so the merge is done per-key in SQL
 * via jsonb_object_agg over the delta keys, then overlaid on the
 * existing stats with `||` (preserving all non-delta keys).
 */
export async function mergeStats(
  client: pg.PoolClient,
  userId: string,
  stats: Record<string, number>
): Promise<void> {
  await client.query(
    `UPDATE player_states ps
       SET stats = COALESCE(ps.stats, '{}'::jsonb) || COALESCE(
             (SELECT jsonb_object_agg(deltas.key,
                       (COALESCE((ps.stats->deltas.key)::numeric, 0) + deltas.value::numeric))
              FROM jsonb_each($1) AS deltas),
             '{}'::jsonb),
           updated_at = NOW()
     WHERE ps.user_id = $2`,
    [JSON.stringify(stats), userId]
  );
}

export async function createForNewUser(
  userId: string,
  startLocationId: string
): Promise<void> {
  await queryOLTP(
    `INSERT INTO player_states (user_id, current_location_id, time_blocks, credits, gold_credits, current_day, story_beat, flags, alignment)
     VALUES ($1, $2, 48, 100, 0, 1, 'prologue', '{}'::jsonb, 'neutral')`,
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
  let expr = `COALESCE(stats, '{}'::jsonb)`;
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
    `UPDATE player_states SET stats = ${expr}, updated_at = NOW() WHERE user_id = $1`,
    params
  );
}
