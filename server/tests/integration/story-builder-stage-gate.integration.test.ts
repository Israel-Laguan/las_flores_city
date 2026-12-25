/**
 * Integration test — stage gate + interrupted-staging recovery (M54).
 *
 * Real OLTP rows and real file writes through the /stage and /retry routes.
 * Isolation: private UUIDs, a temp content dir via a process.cwd spy (re-created
 * per test because restoreMocks strips it), rows removed in afterAll.
 */
import { describe, test, expect, beforeAll, afterAll, beforeEach, jest } from '@jest/globals';
import express from 'express';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import * as yaml from 'js-yaml';
import { oltpPool, queryOLTP } from '@las-flores/infra';

jest.mock('../../src/middleware/adminAuth.js', () => ({
  authAndAdminMiddleware: (_req: any, _res: any, next: any) => next(),
}));
jest.mock('../../src/services/AdminEventEmitter.js', () => ({ emitAdminEvent: jest.fn() }));

import { adminStoryBuilderRouter } from '../../src/routes/admin-story-builder.js';
import { aiCritiqueService } from '../../src/services/AICritiqueService.js';
import { contentPlanService } from '../../src/services/ContentPlanService.js';
import * as LocalDraftService from '../../src/services/LocalDraftService.js';
import { withPlanStagingLock } from '../../src/services/PlanStagingLock.js';
import { runSolidify } from '../../src/services/StoryBuilderSolidify.js';

// Dedicated synthetic UUIDs (collision-avoidance): used by no other suite.
const PLAN_ID = 'e5400000-0000-4000-8000-0000000000a1';
const ITEM_ID = 'e5400000-0000-4000-8000-0000000000a2';
const REL = 'characters/m54_gate/char_m54_gate.yaml';

const PLAN = {
  // Deliberately not the row id: provenance must come from the row, not the JSON.
  id: 'e5400000-0000-4000-8000-0000000000a3',
  description: 'M54 stage gate fixture',
  status: 'approved',
  items: [{
    id: ITEM_ID, type: 'character', action: 'create', name: 'M54 Gate', slug: 'm54_gate',
    fields: {
      title: 'Clerk',
      description: 'Fixture character.',
      metadata: { type: 'human', role: 'npc', faction: 'none', personality: 'calm' },
    },
    assetNeeds: [], dependsOn: [],
  }],
  links: [],
};

const app = express();
app.use(express.json());
app.use('/admin/story-builder', adminStoryBuilderRouter);

let tmpDir: string;
let file: string;

async function cleanRows(): Promise<void> {
  await queryOLTP('DELETE FROM planning.job_runs WHERE plan_id = $1', [PLAN_ID]);
  await queryOLTP('DELETE FROM planning.plans WHERE id = $1', [PLAN_ID]);
}

async function seed(status: string, idleMinutes = 0, plan: unknown = PLAN): Promise<void> {
  await queryOLTP(
    `INSERT INTO planning.plans (id, description, plan_json, status, updated_at)
     VALUES ($1, 'M54 stage gate fixture', $2::jsonb, $3, NOW() - make_interval(mins => $4))`,
    [PLAN_ID, JSON.stringify(plan), status, idleMinutes],
  );
}

async function writeFile(data: Record<string, unknown>): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, yaml.dump(data), 'utf-8');
}

const post = (action: 'stage' | 'retry') => request(app).post(`/admin/story-builder/plans/${PLAN_ID}/${action}`);
const readFile = async () => yaml.load(await fs.readFile(file, 'utf-8')) as any;
const status = async () =>
  (await queryOLTP<{ status: string }>('SELECT status FROM planning.plans WHERE id = $1', [PLAN_ID])).rows[0].status;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm54-gate-'));
  file = path.join(tmpDir, 'content', REL);
});

afterAll(async () => {
  await cleanRows();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

beforeEach(async () => {
  jest.spyOn(process, 'cwd').mockReturnValue(path.join(tmpDir, 'server'));
  await fs.rm(path.join(tmpDir, 'content'), { recursive: true, force: true });
  await cleanRows();
});

describe('stage gate', () => {
  test('rejects a proposed plan and writes nothing', async () => {
    await seed('proposed');
    const res = await post('stage');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/must be approved/);
    await expect(fs.access(file)).rejects.toThrow();
    expect(await status()).toBe('proposed');
  });

  test('stages an approved plan and stamps the row id', async () => {
    await seed('approved');
    const res = await post('stage');
    expect(res.body).toMatchObject({ success: true });
    expect(await status()).toBe('staged');
    expect(await readFile()).toMatchObject({ id: ITEM_ID, plan_id: PLAN_ID, generated_at: expect.any(String) });
  });

  test('a plan that fails schema validation is not left in staging', async () => {
    await seed('approved', 0, {});
    expect((await post('stage')).status).toBe(400);
    expect(await status()).toBe('failed');
  });
});

describe('interrupted staging', () => {
  test.each(['retry', 'stage'] as const)('/%s reconciles files the plan already wrote', async (action) => {
    await seed('approved');
    await post('stage');
    await writeFile({ ...(await readFile()), portrait_urls: [{ url: 'http://minio/kept.png' }] });
    // Re-insert: a trigger resets updated_at on UPDATE, so the row can't be backdated.
    await cleanRows();
    await seed('staging', 60);

    const res = await post(action);
    expect(res.body).toMatchObject({ success: true });
    expect(await status()).toBe('staged');
    expect(await readFile()).toMatchObject({
      plan_id: PLAN_ID, title: 'Clerk', portrait_urls: [{ url: 'http://minio/kept.png' }],
    });
  });

  test('never overwrites a file the plan did not write', async () => {
    await seed('staging', 60);
    await writeFile({ id: ITEM_ID, name: 'Hand written' });
    const res = await post('retry');
    expect(res.body.success).toBe(false);
    expect(await status()).toBe('failed');
    expect(await readFile()).toEqual({ id: ITEM_ID, name: 'Hand written' });
  });

  test('does not take over a run that still holds the lock, however long it takes', async () => {
    await seed('staging', 60);
    await withPlanStagingLock(PLAN_ID, { wait: false }, async () => {
      expect((await post('retry')).status).toBe(409);
      expect(await status()).toBe('staging');
    });
    // The lock is free again: the plan can be recovered at once.
    expect((await post('retry')).body).toMatchObject({ success: true });
  });

  test('two concurrent retries stage the plan once', async () => {
    await seed('failed');
    const codes = (await Promise.all([post('retry'), post('retry')])).map((r) => r.status).sort();
    // The loser hits either the lock (409) or the already-staged status (400).
    expect(codes[0]).toBe(200);
    expect([400, 409]).toContain(codes[1]);
    expect(await status()).toBe('staged');
  });

  test('a run whose plan was moved by someone else reports a conflict, not success', async () => {
    await seed('approved');
    jest.spyOn(LocalDraftService, 'autoSelectDefaultDrafts').mockImplementation(async () => {
      await queryOLTP(`UPDATE planning.plans SET status = 'failed' WHERE id = $1`, [PLAN_ID]);
    });
    expect((await post('stage')).status).toBe(409);
    expect(await status()).toBe('failed');
  });

  test('a run that lost its database connection still keeps others out until it ends', async () => {
    await seed('staging');
    await withPlanStagingLock(PLAN_ID, { wait: false }, async (client) => {
      const { rows } = await client.query('SELECT pg_backend_pid() AS pid');
      const lost = new Promise((resolve) => client.once('error', resolve));
      await queryOLTP('SELECT pg_terminate_backend($1)', [rows[0].pid]);
      await lost;
      // Same plan, other spelling of the id.
      const retry = await request(app).post(`/admin/story-builder/plans/${PLAN_ID.toUpperCase()}/retry`);
      expect(retry.status).toBe(409);
      expect(await status()).toBe('staging');
    });
    expect((await post('retry')).status).toBe(200);
  });

  test('another process holding the advisory lock blocks a retry', async () => {
    await seed('staging');
    const other = await oltpPool.connect();
    const key = `hashtextextended('plan-staging:' || $1::uuid, 0)`;
    try {
      await other.query(`SELECT pg_advisory_lock(${key})`, [PLAN_ID]);
      expect((await post('retry')).status).toBe(409);
    } finally {
      await other.query(`SELECT pg_advisory_unlock(${key})`, [PLAN_ID]);
      other.release();
    }
    expect((await post('retry')).status).toBe(200);
  });

  test('runs waiting for the same plan take no database connections', async () => {
    await seed('verified');
    let runs: Promise<void>[] = [];
    await withPlanStagingLock(PLAN_ID, { wait: false }, async () => {
      // More than the test pool holds (OLTP_POOL_MAX=5).
      runs = Array.from({ length: 8 }, () => runSolidify(PLAN_ID));
      await new Promise((r) => setTimeout(r, 100));
      expect(await status()).toBe('verified');
    });
    await Promise.all(runs);
  });

  test('a solidify run waits for the lock before reading the plan', async () => {
    await seed('verified');
    let finished = false;
    let run: Promise<void> | undefined;
    await withPlanStagingLock(PLAN_ID, { wait: false }, async () => {
      run = runSolidify(PLAN_ID).then(() => { finished = true; });
      await new Promise((r) => setTimeout(r, 200));
      expect(finished).toBe(false);
    });
    await run;
    expect(await status()).toBe('verified');
  });
});

describe('plans blocked by the validation harness', () => {
  const FOREIGN = { id: ITEM_ID, name: 'Hand written' };
  const solidify = async () => {
    await queryOLTP(`UPDATE planning.plans SET status = 'pending' WHERE id = $1`, [PLAN_ID]);
    await runSolidify(PLAN_ID);
  };
  // An existing character with the same name as the plan's item blocks the plan.
  const block = async () => {
    const context = await contentPlanService.gatherContext();
    const spy = jest.spyOn(contentPlanService, 'gatherContext').mockResolvedValue({
      ...context, characters: [{ id: 'e5400000-0000-4000-8000-0000000000a4', name: 'M54 Gate' }],
    });
    await seed('proposed');
    await solidify();
    spy.mockRestore();
    expect(await status()).toBe('failed');
  };

  test.each(['failed', 'staging'])('/retry refuses a blocked plan in %s with the harness errors', async (from) => {
    await block();
    await queryOLTP('UPDATE planning.plans SET status = $2 WHERE id = $1', [PLAN_ID, from]);
    const res = await post('retry');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, error: expect.stringContaining('matches an existing character') });
    await expect(fs.access(file)).rejects.toThrow();
    expect(await status()).toBe(from);
  });

  test('an edited, approved plan can be retried after a later staging failure', async () => {
    await block();
    const save = (body: object) => request(app).put(`/admin/story-builder/plans/${PLAN_ID}`).send(body);
    const plan = { ...PLAN, description: 'Edited' };
    expect((await save({ plan })).body.data.status).toBe('proposed');
    expect((await save({ plan, status: 'approved' })).status).toBe(200);
    await writeFile(FOREIGN);
    expect((await post('stage')).body.success).toBe(false);
    await fs.rm(file);
    expect((await post('retry')).body).toMatchObject({ success: true });
  });

  test('a plan that passes the harness on a later run can be retried', async () => {
    await block();
    await writeFile(FOREIGN);
    await solidify();
    expect(await status()).toBe('failed');
    await fs.rm(file);
    expect((await post('retry')).body).toMatchObject({ success: true });
  });
});

describe('PUT /plans/:id against real rows', () => {
  const url = `/admin/story-builder/plans/${PLAN_ID}`;

  test('a running solidify job blocks edits', async () => {
    await seed('staged');
    await queryOLTP(
      `INSERT INTO planning.job_runs (plan_id, job_type, status) VALUES ($1, 'solidify', 'running')`,
      [PLAN_ID],
    );
    expect((await request(app).put(url).send({ plan: { ...PLAN, description: 'Edited' } })).status).toBe(409);
    expect(await status()).toBe('staged');
  });

  test('the revision from GET approves the plan once, then is outdated', async () => {
    await seed('proposed');
    const { revision, plan_json } = (await request(app).get(url)).body.data;
    const approve = () => request(app).put(url).send({ plan: plan_json, status: 'approved', revision });
    expect((await approve()).status).toBe(200);
    expect((await approve()).status).toBe(409);
    expect(await status()).toBe('approved');
  });

  test('a save returns the revision for the next one', async () => {
    await seed('proposed');
    const { revision } = (await request(app).get(url)).body.data;
    const save = (rev: string) => request(app).put(url).send({ plan: { ...PLAN, description: 'Edited' }, revision: rev });
    const first = await save(revision);
    expect((await save(first.body.data.revision)).status).toBe(200);
    expect((await save(revision)).status).toBe(409);
  });

  test('content sent to /analyze needs a new approval too', async () => {
    jest.spyOn(aiCritiqueService, 'runCritique').mockResolvedValue({ annotations: [], cached: false } as any);
    await seed('approved');
    const analyze = (body: object) => request(app).post(`${url}/analyze`).send(body);
    expect((await analyze({ plan_json: PLAN })).status).toBe(200);
    expect(await status()).toBe('approved');
    expect((await analyze({ plan_json: { ...PLAN, description: 'Edited' }, revision: 'stale' })).status).toBe(409);
    expect((await analyze({ plan_json: { ...PLAN, description: 'Edited' } })).status).toBe(200);
    expect(await status()).toBe('proposed');
  });
});
