import { getCache, queryOLTP, setCache } from '@las-flores/infra';
import { currentGameId } from '../database/repositories/RunClock.js';

/**
 * Caches what a player sees of their current run. The entry names the run, so a load that was still busy when the next
 * run started cannot bring the old one back. The run is read first: an entry can only be too new for it, never too old.
 */
export async function cachedForRun<T>(userId: string, key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
  const { rows } = await queryOLTP<{ game_id: string | null }>(`SELECT ${currentGameId('$1')} AS game_id`, [userId]);
  const gameId = rows[0]?.game_id ?? null;
  const cached = await getCache<{ gameId: string | null; data: T }>(key);
  if (cached && cached.gameId === gameId) return cached.data;
  const data = await load();
  if (data !== null) await setCache(key, { gameId, data }, ttlSeconds);
  return data;
}
