/* eslint-disable max-lines-per-function */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { queryOLTP, deleteCache } from '@las-flores/infra';
import { withSchemaLock } from '../helpers/schemaLock.js';
import {
  startJobRun,
  commitStage,
  hasCommittedStage,
  nextAttempt,
  markOrphanedResumable,
  getJobRun,
} from '../../src/services/JobRunService.js';
import { resumeSolidify } from '../../src/services/StoryBuilderOrchestrator.js';
import { JOB_CACHE_PREFIX } from '../../src/services/StoryBuilderJobStatus.js';

// Dedicated synthetic UUIDs reserved for this suite. They must not collide with
// seed data or with fixtures in other integration suites.
const TEST_PLAN_ID = 'e0000000-e29b-41d4-a716-446655440099';

async function cleanUp() {
  await queryOLTP('DELETE FROM planning.job_runs WHERE plan_id = $1', [TEST_PLAN_ID]);
  await queryOLTP('DELETE FROM planning.plans WHERE id = $1', [TEST_PLAN_ID]);
}

async function applyMigration(filename: string): Promise<void> {
  const sql = fs.readFileSync(
    path.resolve(process.cwd(), 'src/database/migrations', filename),
    'utf-8'
  );
  // Run on the locked client so the DDL actually executes under the advisory
  // lock (a separate pool connection via queryOLTP would not be). No catch:
  // migrations 047/062/074 are fully idempotent (CREATE ... IF NOT EXISTS /
  // ADD COLUMN IF NOT EXISTS), so any thrown error is a genuine connection/syntax
  // failure that must not be swallowed.
  await withSchemaLock(async (client) => {
    await client.query(sql);
  });
}

beforeAll(async () => {
  await applyMigration('047_content_plans.sql');
  await applyMigration('062_job_runs.sql');
  await applyMigration('074_job_runs_run_token.sql');

  await cleanUp();
  await queryOLTP(
    `INSERT INTO planning.plans (id, description, plan_json, status)
     VALUES ($1, 'test plan', '{}'::jsonb, 'staged')
     ON CONFLICT (id) DO NOTHING`,
    [TEST_PLAN_ID],
  );
});

afterAll(async () => {
  await cleanUp();
});

describe('job_runs resume integration', () => {
  beforeEach(async () => {
    await queryOLTP('DELETE FROM planning.job_runs WHERE plan_id = $1', [TEST_PLAN_ID]);
  });

  it('commitStage guards against double-apply', async () => {
    const run = await startJobRun(TEST_PLAN_ID, 'solidify');
    await commitStage(run.id, 'staging');
    await commitStage(run.id, 'staging');
    const after = await getJobRun(TEST_PLAN_ID, 'solidify');
    expect(after!.committedStages).toEqual(['staging']);
  });

  it('hasCommittedStage returns true for committed stages', async () => {
    const run = await startJobRun(TEST_PLAN_ID, 'solidify');
    await commitStage(run.id, 'staging');
    await commitStage(run.id, 'migrated');
    expect(await hasCommittedStage(TEST_PLAN_ID, 'solidify', 'staging')).toBe(true);
    expect(await hasCommittedStage(TEST_PLAN_ID, 'solidify', 'migrated')).toBe(true);
    expect(await hasCommittedStage(TEST_PLAN_ID, 'solidify', 'verified')).toBe(false);
  });

  it('nextAttempt increments attempt with backoff delay', async () => {
    await startJobRun(TEST_PLAN_ID, 'plan_fill');
    const adv = await nextAttempt(TEST_PLAN_ID, 'plan_fill');
    expect(adv.exhausted).toBe(false);
    expect(adv.delayMs).toBeGreaterThan(0);
    const run = await getJobRun(TEST_PLAN_ID, 'plan_fill');
    expect(run!.attempt).toBe(2);
    expect(run!.status).toBe('running');
  });

  it('nextAttempt exhausts after maxAttempts', async () => {
    await startJobRun(TEST_PLAN_ID, 'solidify', { maxAttempts: 2 });
    await nextAttempt(TEST_PLAN_ID, 'solidify'); // attempt -> 2
    const adv = await nextAttempt(TEST_PLAN_ID, 'solidify'); // exhausted
    expect(adv.exhausted).toBe(true);
    const run = await getJobRun(TEST_PLAN_ID, 'solidify');
    expect(run!.status).toBe('failed');
  });

  it('markOrphanedResumable flips running jobs and returns them', async () => {
    await startJobRun(TEST_PLAN_ID, 'solidify');
    const orphaned = await markOrphanedResumable();
    expect(orphaned.some(o => o.planId === TEST_PLAN_ID && o.jobType === 'solidify')).toBe(true);
    const run = await getJobRun(TEST_PLAN_ID, 'solidify');
    expect(run!.status).toBe('resumable');
  });

  it('legacy resumable run with no runToken still surfaces a terminal plan status', async () => {
    // A pre-074 resumable run left behind after a crash has no run_token, and the
    // job-status cache has been evicted. resumeSolidify must reject the unguarded
    // resume (newer-run protection) AND record the failure via the DB plan status
    // so the polling endpoint stops reporting a nonterminal `staging`/`migrating`
    // state and the user can retry.
    await queryOLTP('DELETE FROM planning.job_runs WHERE plan_id = $1', [TEST_PLAN_ID]);
    await queryOLTP(
      `INSERT INTO planning.plans (id, description, plan_json, status)
       VALUES ($1, 'resume-legacy', '{}'::jsonb, 'staging')
       ON CONFLICT (id) DO UPDATE SET status = 'staging', plan_json = '{}'::jsonb`,
      [TEST_PLAN_ID],
    );
    // Simulate a cache eviction for this plan's job-status key.
    await deleteCache(`${JOB_CACHE_PREFIX}${TEST_PLAN_ID}`);
    // Insert a legacy resumable run with a NULL run_token (pre-074).
    await queryOLTP(
      `INSERT INTO planning.job_runs (plan_id, job_type, status, attempt, max_attempts, run_token)
       VALUES ($1, 'solidify', 'resumable', 1, 3, NULL)`,
      [TEST_PLAN_ID],
    );

    await resumeSolidify(TEST_PLAN_ID);

    const run = await getJobRun(TEST_PLAN_ID, 'solidify');
    expect(run!.status).toBe('failed');
    const plan = await queryOLTP<{ status: string }>(
      'SELECT status FROM planning.plans WHERE id = $1', [TEST_PLAN_ID],
    );
    expect(plan.rows[0].status).toBe('failed');
  });

  it.each(['staged', 'migrated'])(
    'legacy no-token resume preserves a manually %s plan (does not clobber to failed)',
    async (midStatus) => {
      await queryOLTP('DELETE FROM planning.job_runs WHERE plan_id = $1', [TEST_PLAN_ID]);
      await queryOLTP(
        `INSERT INTO planning.plans (id, description, plan_json, status)
         VALUES ($1, 'resume-legacy', '{}'::jsonb, $2)
         ON CONFLICT (id) DO UPDATE SET status = $2, plan_json = '{}'::jsonb`,
        [TEST_PLAN_ID, midStatus],
      );
      await deleteCache(`${JOB_CACHE_PREFIX}${TEST_PLAN_ID}`);
      await queryOLTP(
        `INSERT INTO planning.job_runs (plan_id, job_type, status, attempt, max_attempts, run_token, committed_stages)
         VALUES ($1, 'solidify', 'resumable', 1, 3, NULL, $2::jsonb)`,
        [TEST_PLAN_ID, '[]'],
      );
      await resumeSolidify(TEST_PLAN_ID);

      const plan = await queryOLTP<{ status: string }>(
        'SELECT status FROM planning.plans WHERE id = $1', [TEST_PLAN_ID],
      );
      expect(plan.rows[0].status).toBe(midStatus);
    },
  );

  it.each(['staged', 'migrated'])(
    'legacy no-token resume flips a %s plan to failed when this run committed the marker',
    async (midStatus) => {
      // Same setup as the preserve test above, except the legacy run's own
      // lifecycle committed the matching stage marker (a crash right after
      // solidify's own commit). The OR-branch must flip these to `failed` so
      // the retry route accepts the plan again.
      await queryOLTP('DELETE FROM planning.job_runs WHERE plan_id = $1', [TEST_PLAN_ID]);
      await queryOLTP(
        `INSERT INTO planning.plans (id, description, plan_json, status)
         VALUES ($1, 'resume-legacy', '{}'::jsonb, $2)
         ON CONFLICT (id) DO UPDATE SET status = $2, plan_json = '{}'::jsonb`,
        [TEST_PLAN_ID, midStatus],
      );
      await deleteCache(`${JOB_CACHE_PREFIX}${TEST_PLAN_ID}`);
      const committedStages =
        midStatus === 'staged'
          ? '["staging","publish","staged"]'
          : '["staging","publish","staged","migrated"]';
      await queryOLTP(
        `INSERT INTO planning.job_runs (plan_id, job_type, status, attempt, max_attempts, run_token, committed_stages)
         VALUES ($1, 'solidify', 'resumable', 1, 3, NULL, $2::jsonb)`,
        [TEST_PLAN_ID, committedStages],
      );
      await resumeSolidify(TEST_PLAN_ID);

      const run = await getJobRun(TEST_PLAN_ID, 'solidify');
      expect(run!.status).toBe('failed');
      const plan = await queryOLTP<{ status: string }>(
        'SELECT status FROM planning.plans WHERE id = $1', [TEST_PLAN_ID],
      );
      expect(plan.rows[0].status).toBe('failed');
    },
  );

  it('legacy no-token resume is a no-op when a newer running solidify run owns the plan', async () => {
    // resumeSolidify resolves the LATEST solidify run first (getJobRun). When the
    // newest run is a newer `running` run that owns the plan, resumeSolidify
    // returns early on `run.status !== 'resumable'` — the legacy no-token branch
    // (and its plan-status write) is never reached, so the newer run's `staging`
    // status is preserved. This exercises the newest-run-wins READ gate; the
    // ownership-guard WRITE path itself is covered by the mid-pipeline flip tests.
    await queryOLTP('DELETE FROM planning.job_runs WHERE plan_id = $1', [TEST_PLAN_ID]);
    await queryOLTP(
      `INSERT INTO planning.plans (id, description, plan_json, status)
       VALUES ($1, 'resume-legacy', '{}'::jsonb, 'staging')
       ON CONFLICT (id) DO UPDATE SET status = 'staging', plan_json = '{}'::jsonb`,
      [TEST_PLAN_ID],
    );
    await deleteCache(`${JOB_CACHE_PREFIX}${TEST_PLAN_ID}`);

    // Legacy resumable run (no run_token), created FIRST.
    await queryOLTP(
      `INSERT INTO planning.job_runs (plan_id, job_type, status, attempt, max_attempts, run_token)
       VALUES ($1, 'solidify', 'resumable', 1, 3, NULL)`,
      [TEST_PLAN_ID],
    );
    // A NEWER solidify run starts and owns the plan.
    await startJobRun(TEST_PLAN_ID, 'solidify', { runToken: 'f0000000-e29b-41d4-a716-446655440099' });

    await resumeSolidify(TEST_PLAN_ID);

    // resumeSolidify early-returned on the newer `running` run, so it neither
    // flipped the legacy run to failed nor modified the plan status.
    const runs = await queryOLTP<{ status: string }>(
      'SELECT status FROM planning.job_runs WHERE plan_id = $1 ORDER BY created_at ASC, id ASC',
      [TEST_PLAN_ID],
    );
    expect(runs.rows.map((r) => r.status)).toEqual(['resumable', 'running']);
    const plan = await queryOLTP<{ status: string }>(
      'SELECT status FROM planning.plans WHERE id = $1', [TEST_PLAN_ID],
    );
    // The newer run's `staging` status is preserved, not clobbered to `failed`.
    expect(plan.rows[0].status).toBe('staging');
  });
});
