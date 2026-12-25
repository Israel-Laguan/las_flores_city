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
import { queryOLTP } from '@las-flores/infra';

jest.mock('../../src/middleware/adminAuth.js', () => ({
  authAndAdminMiddleware: (_req: any, _res: any, next: any) => next(),
}));
jest.mock('../../src/services/AdminEventEmitter.js', () => ({ emitAdminEvent: jest.fn() }));

import { adminStoryBuilderRouter } from '../../src/routes/admin-story-builder.js';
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
    expect(codes[1]).toBeGreaterThanOrEqual(400);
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
});
