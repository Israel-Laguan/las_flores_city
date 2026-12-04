import { afterAll, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { queryOLTP } from '@las-flores/infra';
import { createSceneIntakeRouter } from '../../src/routes/admin-scene-intake.js';

// The router applies the admin middleware; HTTP tests bypass it (same as plans-intake.integration.test.ts).
jest.mock('../../src/middleware/adminAuth.js', () => ({
  authAndAdminMiddleware: (_req: any, _res: any, next: any) => next(),
}));

// SC-M4. Plans get server-generated UUIDs, so this suite tracks the ids it creates and deletes exactly those in
// afterAll (plan_deltas cascade). The unique title prefix avoids colliding with rows from sibling suites.
const TITLE = 'sc-m4-scene-intake-it';
const created: string[] = [];

const app = express();
app.use(express.json());
app.use('/admin/scene-intake', createSceneIntakeRouter());

afterAll(async () => {
  if (created.length) await queryOLTP('DELETE FROM planning.plans WHERE id = ANY($1::uuid[])', [created]);
});

describe('scene intake HTTP', () => {
  test('POST stores an invalid proposal as a draft with review issues, and GET returns it with deltas', async () => {
    const res = await request(app)
      .post('/admin/scene-intake/plans')
      .send({ title: TITLE, description: 'd', scene: { slug: 'not_a_valid_scene' }, flags: [{ slug: 'it_flag', meaning: 'm', semantics: 'latching' }] });
    expect(res.status).toBe(201);
    created.push(res.body.data.planId);
    expect(res.body.data.status).toBe('draft');
    expect(res.body.data.review.ok).toBe(false);
    expect(res.body.data.deltas.map((d: { entity_type: string }) => d.entity_type)).toEqual(['flag', 'scene_def']);

    const row = await queryOLTP('SELECT status, title FROM planning.plans WHERE id = $1', [res.body.data.planId]);
    expect(row.rows[0]).toEqual({ status: 'draft', title: TITLE });

    const got = await request(app).get(`/admin/scene-intake/plans/${res.body.data.planId}`);
    expect(got.status).toBe(200);
    expect(got.body.data.deltas).toHaveLength(2);
    expect(got.body.data.review.counts.error).toBeGreaterThan(0);
  });

  test('list includes the created plan; bad body is 400 and unknown plan is 404', async () => {
    const list = await request(app).get('/admin/scene-intake/plans?limit=100');
    expect(list.status).toBe(200);
    // Match this run's own plan by id (a leftover row with the same title must not satisfy it).
    expect(list.body.data.plans.some((p: { planId: string }) => p.planId === created[0])).toBe(true);
    expect((await request(app).post('/admin/scene-intake/plans').send({ title: TITLE })).status).toBe(400);
    expect((await request(app).get('/admin/scene-intake/plans/00000000-0000-4000-8000-0000000000ff')).status).toBe(404);
  });
});
