// Relationships belong to the run (runtime.relationships), the same rows runtime dialogue uses. This file is how the
// server reads and changes them. user_relationships is what a player had before runs owned them: copied once, never written.
import { applyRelationshipDeltas } from '@las-flores/api-runtime';
import { PgRelationshipRepository, type QueryFn } from '@las-flores/db';
import { oltpPool } from '@las-flores/infra';
import type pg from 'pg';
import { currentGameId } from './RunClock.js';
import { RelationshipDeltaSchema, type RelationshipDelta, type RelationshipSnapshot } from '@las-flores/shared';

/**
 * SQL: what runtime tables call a character. `character` is the alias of a `characters` row.
 * One without a slug goes by its id, until `renameToSlug`.
 */
export const characterKey = (character: string): string => `COALESCE(${character}.slug, ${character}.id::text)`;

/** A character got its slug: runs that know it by its id now know it by the slug. Merges the way migration 119 does. */
export async function renameToSlug(client: pg.PoolClient, characterId: string, slug: string): Promise<void> {
  const params = [characterId, slug];
  await client.query(
    `INSERT INTO runtime.relationships AS r (game_id, character_id, trust, familiarity, alignment, tension, debt, visibility,
                                             status, posture, daily_vibe, memory, flags, last_encounter_day, last_decay_day)
     SELECT game_id, $2, trust, familiarity, alignment, tension, debt, visibility,
            status, posture, daily_vibe, memory, flags, last_encounter_day, last_decay_day
       FROM runtime.relationships WHERE character_id = $1
     ON CONFLICT (game_id, character_id) DO UPDATE SET
       trust = EXCLUDED.trust, familiarity = EXCLUDED.familiarity, alignment = EXCLUDED.alignment, tension = EXCLUDED.tension,
       debt = EXCLUDED.debt, visibility = EXCLUDED.visibility, status = EXCLUDED.status, flags = r.flags || EXCLUDED.flags,
       last_encounter_day = GREATEST(r.last_encounter_day, EXCLUDED.last_encounter_day),
       last_decay_day = GREATEST(r.last_decay_day, EXCLUDED.last_decay_day)`,
    params
  );
  await client.query('DELETE FROM runtime.relationships WHERE character_id = $1', [characterId]);
  // Not expected to meet a thread under the slug: only the server makes threads, under `characterKey`. If one does, the thread under the id wins.
  await client.query(
    `INSERT INTO runtime.message_threads (game_id, character_id, current_node_id, chat_history, unread, last_npc_message_at)
     SELECT game_id, $2, current_node_id, chat_history, unread, last_npc_message_at FROM runtime.message_threads WHERE character_id = $1
     ON CONFLICT (game_id, character_id) DO UPDATE SET
       current_node_id = EXCLUDED.current_node_id, chat_history = EXCLUDED.chat_history, unread = EXCLUDED.unread,
       last_npc_message_at = EXCLUDED.last_npc_message_at`,
    params
  );
  await client.query('DELETE FROM runtime.message_threads WHERE character_id = $1', [characterId]);
}

const meter = (name: string): string => `COALESCE((r.flags#>>'{meters,${name}}')::int, 0)`;

/** SQL: the relationship `r`, a runtime.relationships row or the empty side of a LEFT JOIN, under the names the API uses. */
export const RELATIONSHIP_COLUMNS = `
  ${meter('friendship')} AS friendship_level, ${meter('romance')} AS romance_level,
  ${meter('bond')} AS bond_level, ${meter('vibe')} AS daily_vibe,
  COALESCE(r.trust, 0) AS trust, COALESCE(r.familiarity, 0) AS familiarity, COALESCE(r.alignment, 0) AS alignment,
  COALESCE(r.tension, 0) AS tension, COALESCE(r.debt, 0) AS debt, COALESCE(r.visibility, 0) AS visibility,
  COALESCE(r.status, 'STRANGER') AS relationship_status`;

/**
 * The player's relationships with these characters in their current run, by the ids as given: a UUID can be written in
 * more than one way. No entry means they have not met in it.
 */
export async function getRelationships(
  db: Pick<pg.PoolClient, 'query'>,
  userId: string,
  characterIds: readonly string[]
): Promise<Map<string, RelationshipSnapshot>> {
  const { rows } = await db.query(
    `SELECT asked.id AS asked_id, c.id AS character_id, ${RELATIONSHIP_COLUMNS}, r.last_encounter_day, r.flags, r.updated_at
       FROM unnest($2::text[]) asked(id) JOIN characters c ON c.id = asked.id::uuid
       JOIN runtime.relationships r ON r.character_id = ${characterKey('c')}
      WHERE r.game_id = ${currentGameId('$1')}`,
    [userId, characterIds]
  );
  return new Map(rows.map((row) => {
    // `meters`, `memory` and `hangout` are the runtime's own keys, not flags a script set.
    const { meters: _meters, memory, hangout: _hangout, ...flags } = row.flags;
    return [row.asked_id, {
      characterId: row.character_id,
      friendshipLevel: row.friendship_level,
      romanceLevel: row.romance_level,
      axes: {
        trust: row.trust, familiarity: row.familiarity, alignment: row.alignment,
        tension: row.tension, debt: row.debt, visibility: row.visibility,
      },
      bondLevel: row.bond_level,
      dailyVibe: row.daily_vibe,
      status: row.relationship_status,
      lastInteractionDay: row.last_encounter_day,
      memory: memory ?? {},
      flags,
      updatedAt: row.updated_at,
    }];
  }));
}

export async function getRelationship(
  client: pg.PoolClient, userId: string, characterId: string
): Promise<RelationshipSnapshot | null> {
  return (await getRelationships(client, userId, [characterId])).get(characterId) ?? null;
}

/** The same on the shared pool, for choice filtering (M48). `null` is the missing-row signal of `relationshipPassesFilters`. */
export async function getRelationshipForFilter(userId: string, characterId: string): Promise<RelationshipSnapshot | null> {
  return (await getRelationships(oltpPool, userId, [characterId])).get(characterId) ?? null;
}

/**
 * When each relationship last changed, `null` for one that does not exist: what `validateRelationshipVersions` compares.
 * Nothing changes a relationship without the run lock, which the caller holds.
 */
export async function getRelationshipUpdatedAts(
  client: pg.PoolClient,
  userId: string,
  characterIds: readonly string[]
): Promise<Record<string, Date | null>> {
  const found = await getRelationships(client, userId, characterIds);
  return Object.fromEntries(characterIds.map((id) => [id, found.get(id)?.updatedAt ?? null]));
}

/** What friendship and romance also move on the six axes. */
function normalizeDelta(input: RelationshipDelta): RelationshipDelta {
  const parsed = RelationshipDeltaSchema.parse(input);
  const axes = { ...(parsed.axes ?? {}) };
  if (parsed.friendship !== undefined) {
    axes.familiarity = (axes.familiarity ?? 0) + parsed.friendship;
    axes.visibility = (axes.visibility ?? 0) + parsed.friendship;
    axes.trust = (axes.trust ?? 0) + Math.trunc(parsed.friendship / 2);
  }
  if (parsed.romance !== undefined) {
    axes.tension = (axes.tension ?? 0) + Math.trunc(parsed.romance / 2);
  }
  return { ...parsed, axes };
}

/**
 * Call it in the transaction that locked the run. The action that ends a run still counts, so this does not check.
 * `markInteraction: false` leaves the day they last met alone.
 */
export async function applyRelationshipDelta(
  client: pg.PoolClient,
  userId: string,
  characterId: string,
  input: RelationshipDelta,
  { markInteraction = true }: { markInteraction?: boolean } = {}
): Promise<void> {
  const { axes, friendship, romance, bond, vibe, status, flags, memory } = normalizeDelta(input);
  const { rows } = await client.query<{ game_id: string; current_day: number; slug: string }>(
    `SELECT g.game_id, g.current_day, ${characterKey('c')} AS slug
       FROM runtime.games g, characters c WHERE g.game_id = ${currentGameId('$1')} AND c.id = $2`,
    [userId, characterId]
  );
  if (rows.length === 0) throw new Error(`No run or no character ${characterId} for this relationship change`);
  const [{ game_id: gameId, current_day: day, slug }] = rows;
  await applyRelationshipDeltas(
    new PgRelationshipRepository(client.query.bind(client) as QueryFn),
    gameId,
    { [slug]: { ...axes, friendship, romance, bond, vibe } },
    { set: { [slug]: { status, flags, memory } }, day: markInteraction ? day : undefined },
  );
}

/** The older `relationship_change` of a choice: friendship or romance, which also moves the bond. */
export async function applyLegacyRelationshipChange(
  client: pg.PoolClient,
  userId: string,
  characterId: string,
  stat: 'friendship' | 'romance',
  amount: number
): Promise<void> {
  const delta = stat === 'friendship' ? { friendship: amount } : { romance: amount, axes: { visibility: amount } };
  await applyRelationshipDelta(client, userId, characterId, { ...delta, bond: amount }, { markInteraction: amount !== 0 });
}
