import type { PoolClient } from 'pg';
import { oltpPool } from '@las-flores/infra';

// `::uuid` normalizes the spelling: an upper-case id in a URL is the same plan.
const LOCK_KEY = `hashtextextended('plan-staging:' || $1::uuid, 0)`;

/** The run holding each plan in this process; settles (never rejects) when it ends. */
const activeRuns = new Map<string, Promise<void>>();

/**
 * Runs `fn` while holding the plan, shared by manual staging and solidify so only
 * one of them touches a plan's files at a time. Returns null when `wait` is false
 * and the plan is taken.
 *
 * Two layers. Within this process, runs queue here until the previous one has
 * finished, even if it lost its database connection; waiting takes no pool client.
 * Across processes, a session advisory lock does the same, and Postgres drops it
 * when a process dies, so a plan in `staging` whose lock is free was interrupted.
 *
 * `fn` gets the client holding the lock: write the final status through it, so a run
 * that lost its connection (and so its lock) fails instead of finalizing the plan.
 * shortcut: with several intake processes, a run that loses only its connection can
 * overlap one in another process; fence the file writers before running more than one.
 */
export async function withPlanStagingLock<T>(
  planId: string,
  { wait }: { wait: boolean },
  fn: (client: PoolClient) => Promise<T>,
): Promise<T | null> {
  const key = planId.toLowerCase();
  while (activeRuns.has(key)) {
    if (!wait) return null;
    await activeRuns.get(key);
  }
  const run = runWithAdvisoryLock(planId, wait, fn);
  const release = () => { activeRuns.delete(key); };
  activeRuns.set(key, run.then(release, release));
  return run;
}

async function runWithAdvisoryLock<T>(
  planId: string,
  wait: boolean,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T | null> {
  const client = await oltpPool.connect();
  let broken: Error | undefined;
  // A checked-out client with no listener would crash the process on disconnect.
  const onError = (err: Error) => { broken = err; };
  client.on('error', onError);
  let locked = false;
  try {
    try {
      const result = await client.query<{ locked: boolean }>(
        wait
          ? `SELECT true AS locked FROM pg_advisory_lock(${LOCK_KEY})`
          : `SELECT pg_try_advisory_lock(${LOCK_KEY}) AS locked`,
        [planId],
      );
      locked = result.rows[0].locked;
    } catch (err) {
      // The lock may have been granted anyway: destroy the client, don't reuse it.
      broken = err as Error;
      throw err;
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
