// #165: WorldPorts (api-runtime effects) over the runtime.* tables. Delegates to the simulation repositories;
// only the game clock lives here. Run a whole tick on one tx client: `pgWorldPorts((t, p) => client.query(t, p))`
// inside withOLTPTransaction so a tick is atomic. clock.get locks the game row (FOR UPDATE), which serializes
// concurrent ticks ONLY inside that transaction; outside one the lock is released immediately.
import type { WorldPorts } from '@las-flores/api-runtime';
import { withOLTPTransaction } from '@las-flores/infra';
import type { QueryFn } from '../queryFn.js';
import { PgCommitmentRepository, PgInboxRepository, PgRelationshipRepository, PgStoryThreadRepository } from './PgSimulationRepositories.js';

/**
 * Constructs WorldPorts bound to a caller-supplied query function.
 * Callers running a world tick MUST pass a transaction-bound query function
 * (e.g. via `withPgWorldPorts` or `withOLTPTransaction`) so clock + effect writes
 * share one transaction and roll back together on failure.
 */
export function pgWorldPorts(query: QueryFn): WorldPorts {
  if (typeof query !== 'function') {
    throw new TypeError('pgWorldPorts requires a transaction-bound QueryFn');
  }
  return {
    clock: {
      async get(gameId) {
        const { rows } = await query('SELECT current_day, time_blocks FROM runtime.games WHERE game_id = $1 FOR UPDATE', [gameId]);
        if (!rows[0]) throw new Error(`no game ${gameId}`);
        return { day: rows[0].current_day, timeBlocks: rows[0].time_blocks };
      },
      async set(gameId, c) {
        await query('UPDATE runtime.games SET current_day = $2, time_blocks = $3 WHERE game_id = $1', [gameId, c.day, c.timeBlocks]);
      },
    },
    relationships: new PgRelationshipRepository(query),
    threads: new PgStoryThreadRepository(query),
    commitments: new PgCommitmentRepository(query),
    inbox: new PgInboxRepository(query),
  };
}

/** Runs `fn` with `WorldPorts` bound to a single `withOLTPTransaction` client. */
export async function withPgWorldPorts<T>(fn: (ports: WorldPorts) => Promise<T>): Promise<T> {
  return withOLTPTransaction((client) => fn(pgWorldPorts(client.query.bind(client) as QueryFn)));
}
