import type { PoolClient } from 'pg';
import { oltpPool } from '@las-flores/infra';

const LOCK_KEY = `hashtextextended('plan-staging:' || $1, 0)`;

/**
 * Runs `fn` while holding a session advisory lock for the plan, shared by manual
 * staging and solidify so only one of them touches a plan's files at a time.
 * Postgres drops the lock when the process dies, so a plan in `staging` whose lock
 * is free was interrupted. Returns null when `wait` is false and the lock is taken.
 *
 * `fn` gets the client holding the lock: write the final status through it, so a run
 * that lost its connection (and so its lock) fails instead of finalizing the plan.
 * shortcut: a run that loses only its connection can still finish pending file
 * writes; fence the writers too if the database ever restarts under live staging.
 */
export async function withPlanStagingLock<T>(
  planId: string,
  { wait }: { wait: boolean },
  fn: (client: PoolClient) => Promise<T>,
): Promise<T | null> {
  const client = await oltpPool.connect();
  let broken: Error | undefined;
  // A checked-out client with no listener would crash the process on disconnect.
  const onError = (err: Error) => { broken = err; };
  client.on('error', onError);
  let locked = false;
  try {
    if (wait) {
      await client.query(`SELECT pg_advisory_lock(${LOCK_KEY})`, [planId]);
      locked = true;
    } else {
      const result = await client.query<{ locked: boolean }>(`SELECT pg_try_advisory_lock(${LOCK_KEY}) AS locked`, [planId]);
      locked = result.rows[0].locked;
    }
    return locked ? await fn(client) : null;
  } finally {
    if (locked) {
      await client.query(`SELECT pg_advisory_unlock(${LOCK_KEY})`, [planId]).catch((err: Error) => { broken = err; });
    }
    client.off('error', onError);
    // Destroying a broken client also releases whatever lock it still holds.
    client.release(broken);
  }
}
