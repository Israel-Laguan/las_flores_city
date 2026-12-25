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

  test('does not steal a run that is still active', async () => {
    await seed('staging');
    expect((await post('retry')).status).toBe(409);
    expect(await status()).toBe('staging');
  });

  test('a leftover resumable solidify job does not block recovery', async () => {
    await seed('staging', 60);
    await queryOLTP(
      `INSERT INTO planning.job_runs (plan_id, job_type, status) VALUES ($1, 'solidify', 'resumable')`,
      [PLAN_ID],
    );
    expect((await post('retry')).body).toMatchObject({ success: true });
    expect(await status()).toBe('staged');
  });

  test('does not steal a run owned by a solidify job', async () => {
    await seed('staging', 60);
    await queryOLTP(
      `INSERT INTO planning.job_runs (plan_id, job_type, status) VALUES ($1, 'solidify', 'running')`,
      [PLAN_ID],
    );
    expect((await post('retry')).status).toBe(409);
  });
});
