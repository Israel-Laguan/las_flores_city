import { PgRelationshipRepository, type Relationship } from '@las-flores/db';
import { oltpPool, withOLTPTransaction } from '@las-flores/infra';
import { characterKey } from '../../src/database/repositories/RelationshipRepository.js';
import { PlayerStateRepository } from '../../src/database/repositories/PlayerStateRepository.js';
import { RUN_CLOCK_JOIN, currentGameId, lockRun } from '../../src/database/repositories/RunClock.js';

const removePlayers = (userIds: string[], identities: boolean) => withOLTPTransaction(async (client) => {
  const { rows } = await client.query('SELECT player_id FROM identity.legacy_user_map WHERE user_id = ANY($1)', [userIds]);
  const players = rows.map((r) => r.player_id);
  for (const table of ['relationships', 'message_threads', 'story_threads', 'commitments', 'inbox_events', 'reputations']) {
    await client.query(`DELETE FROM runtime.${table} WHERE game_id IN (SELECT game_id FROM runtime.games WHERE player_id = ANY($1))`, [players]);
  }
  for (const table of ['game_resolution', 'game_dialogue_progress', 'game_flags', 'discovered_endings', 'games']) {
    await client.query(`DELETE FROM runtime.${table} WHERE player_id = ANY($1)`, [players]);
  }
  if (!identities) return;
  await client.query('DELETE FROM identity.legacy_user_map WHERE user_id = ANY($1)', [userIds]);
  await client.query('DELETE FROM identity.players WHERE player_id = ANY($1)', [players]);
});

/** Removes every run and the identity of these users. Call it in afterAll: deleting a user does not reach its runs. */
export const removeRuns = (...userIds: string[]): Promise<void> => removePlayers(userIds, true);

/** Gives the user one fresh active run at this clock, with the place and credits of their player_states row. The user needs that row. */
export async function startRunAt(userId: string, clock: { day?: number; remaining?: number } = {}): Promise<{ playerId: string; gameId: string }> {
  await removePlayers([userId], false); // the identity stays: a running router remembers it
  return withOLTPTransaction(async (client) => {
    const { playerId, gameId } = await lockRun(client, userId);
    await client.query('UPDATE runtime.games SET current_day = $2, time_blocks = 48 - $3::int WHERE game_id = $1',
      [gameId, clock.day ?? 1, clock.remaining ?? 48]);
    return { playerId, gameId };
  });
}

/** Puts the player somewhere without a trip. */
export const placeAt = (userId: string, sceneId: string) => oltpPool.query(
  `UPDATE runtime.games g SET location_id = $2 FROM identity.legacy_user_map m
    WHERE m.user_id = $1 AND g.player_id = m.player_id AND g.status = 'active'`, [userId, sceneId]);

/** Where the API says the player is. */
export async function readLocation(userId: string): Promise<string> {
  const { rows } = await oltpPool.query(`SELECT clock.location_id FROM player_states ps ${RUN_CLOCK_JOIN} WHERE ps.user_id = $1`, [userId]);
  return rows[0].location_id;
}

/** The credits of the current run, as the API shows them. */
export async function readCredits(userId: string): Promise<number> {
  const { rows } = await oltpPool.query(`SELECT clock.credits FROM player_states ps ${RUN_CLOCK_JOIN} WHERE ps.user_id = $1`, [userId]);
  return rows[0].credits;
}

/** The id of the current run, as the API shows it. */
export async function readGameId(userId: string): Promise<string> {
  const { rows } = await oltpPool.query(`SELECT clock.game_id FROM player_states ps ${RUN_CLOCK_JOIN} WHERE ps.user_id = $1`, [userId]);
  return rows[0].game_id;
}

interface Story { flags: Record<string, boolean>; state: Record<string, string>; stats: Record<string, number>; story_beat: string; alignment: string }

/** The story of the current run, as the API shows it. */
export async function readStory(userId: string): Promise<Story> {
  const { flags, state, stats, story_beat, alignment } = (await PlayerStateRepository.getFullState(userId))!;
  return { flags, state, stats, story_beat, alignment };
}

/** Replaces the story of the current run; what is left out is as in a new run. The user needs a run. */
export async function seedStory(userId: string, { flags = {}, state = {}, stats = {}, story_beat, alignment = 'neutral' }: Partial<Story>): Promise<void> {
  await withOLTPTransaction(async (client) => {
    await client.query(`DELETE FROM runtime.game_flags WHERE game_id = ${currentGameId('$1')}`, [userId]);
    await client.query(`UPDATE runtime.games SET state = $2, stats = $3, story_beat = $4, alignment = $5 WHERE game_id = ${currentGameId('$1')}`,
      [userId, state, stats, story_beat ?? null, alignment]);
    await PlayerStateRepository.mergeFlags(client, userId, flags);
  });
}

type Closeness = Partial<Pick<Relationship, 'trust' | 'familiarity' | 'alignment' | 'tension' | 'debt' | 'visibility' | 'status' | 'lastEncounterDay' | 'lastDecayDay'>
  & { friendship: number; romance: number; bond: number; vibe: number; memory: Record<string, number>; flags: Record<string, boolean> }>;

/** Sets how close the player and a character are in the current run; what is left out is neutral. The user needs a run. */
export async function seedRelationship(userId: string, characterId: string, closeness: Closeness): Promise<void> {
  const { friendship = 0, romance = 0, bond = 0, vibe = 0, memory = {}, flags = {}, ...rest } = closeness;
  const { rows } = await oltpPool.query(`SELECT ${characterKey('c')} AS slug FROM characters c WHERE c.id = $1`, [characterId]);
  await new PgRelationshipRepository().put({
    gameId: await readGameId(userId), characterId: rows[0].slug, trust: 0, familiarity: 0, alignment: 0, tension: 0, debt: 0, visibility: 0,
    status: 'STRANGER', posture: null, dailyVibe: null, memory: [], lastEncounterDay: null, lastDecayDay: null, ...rest,
    flags: { ...flags, memory, meters: { friendship, romance, bond, vibe } },
  });
}

/** The clock as the API shows it, with blocks remaining. */
export async function readClock(userId: string): Promise<{ current_day: number; time_blocks: number }> {
  const { rows } = await oltpPool.query(`SELECT clock.current_day, clock.time_blocks FROM player_states ps ${RUN_CLOCK_JOIN} WHERE ps.user_id = $1`, [userId]);
  return rows[0];
}
