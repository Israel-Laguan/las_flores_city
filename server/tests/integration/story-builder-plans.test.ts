import { describe, test, expect, jest, afterAll, beforeEach } from '@jest/globals';
import request from 'supertest';
import express from 'express';

// Collision-avoidance: dedicated UUID for test plan
const TEST_PLAN_ID = 'f1e2d3c4-b5a6-4798-8d9e-0f1a2b3c4d5e';
const TEST_USER_ID = '00000000-0000-0000-0000-000000000001';
const MOCK_ITEM_ID = '11111111-2222-3333-4444-555555555555';

const MOCK_PLAN = {
  id: TEST_PLAN_ID,
  description: 'Test plan for integration',
  status: 'proposed',
  items: [
    {
      id: MOCK_ITEM_ID,
      type: 'character',
      action: 'create',
      name: 'Diego',
      slug: 'diego',
      fields: { title: 'Bartender', description: 'A friendly bartender' },
      assetNeeds: [],
      dependsOn: [],
    },
  ],
  links: [],
};

jest.mock('@las-flores/infra', () => ({
  queryOLTP: jest.fn(),
  queryOLAP: jest.fn(async () => ({ rows: [] })),
  getCache: jest.fn(async () => null),
  setCache: jest.fn(async () => true),
  deleteCache: jest.fn(async () => true),
  invalidatePattern: jest.fn(async () => true),
}));

jest.mock('../../src/middleware/adminAuth.js', () => ({
  authAndAdminMiddleware: (_req: any, _res: any, next: any) => {
    _req.userId = TEST_USER_ID;
    next();
  },
}));

jest.mock('../../src/services/ContentPlanService.js', () => ({
  contentPlanService: {
    getLastUsage: jest.fn(() => null),
  },
  ContentPlanService: {
    setStatus: jest.fn(),
    updatePlanJson: jest.fn(),
  },
}));

jest.mock('../../src/services/StoryBuilderOrchestrator.js', () => ({
  executePlan: jest.fn(async () => ({
    success: true,
    createdFiles: ['characters/char_diego.yaml'],
    validationErrors: [],
    migrationResult: { filesProcessed: 1, filesSkipped: 0, filesFailed: 0 },
    assetTasks: [],
  })),
}));

jest.mock('../../src/services/AdminEventEmitter.js', () => ({
  emitAdminEvent: jest.fn(),
}));

// This suite exercises plan CRUD against a fully mocked OLTP layer and does
// not stand up a real Neo4j. The plans router gates its graph-delta lookups
// on `isNeo4jEnabled()`; pin it off so the suite is deterministic regardless
// of the ambient NEO4J_ENABLED env (the graph-authoritative path is covered
// by graph-intake.integration.test.ts).
jest.mock('../../src/services/Neo4jClient.js', () => ({
  ...jest.requireActual('../../src/services/Neo4jClient.js'),
  isNeo4jEnabled: () => false,
}));

const mockDeletePlan = jest.fn();

jest.mock('../../src/services/GraphIntakeService.js', () => {
  class GraphIntakeValidationError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'GraphIntakeValidationError';
    }
  }
  return {
    GraphIntakeService: jest.fn().mockImplementation(() => ({
      deletePlan: mockDeletePlan,
      rejectPlan: jest.fn(),
    })),
    GraphIntakeValidationError,
    GraphIntakeDisabledError: class GraphIntakeDisabledError extends Error {},
  };
});

afterAll(() => {
  jest.clearAllMocks();
});

import '../helpers/enableTestNeo4j.js';

import { adminStoryBuilderRouter } from '../../src/routes/admin-story-builder.js';
import { queryOLTP } from '@las-flores/infra';
import { GraphIntakeValidationError } from '../../src/services/GraphIntakeService.js';

const mockQueryOLTP = queryOLTP as jest.MockedFunction<typeof queryOLTP>;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/admin/story-builder', adminStoryBuilderRouter);
  return app;
}

describe('POST /admin/story-builder/plans', () => {
  const app = makeApp();

  test('returns 400 for missing plan', async () => {
    const res = await request(app)
      .post('/admin/story-builder/plans')
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toMatch(/plan/i);
  });

  test('creates a plan with pre-built plan object', async () => {
    mockQueryOLTP.mockResolvedValueOnce({ rows: [{ id: TEST_PLAN_ID }], rowCount: 1, command: 'INSERT', oid: 0, fields: [] });

    const res = await request(app)
      .post('/admin/story-builder/plans')
      .send({ plan: MOCK_PLAN });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.planId).toBe(TEST_PLAN_ID);
  });
});

describe('GET /admin/story-builder/plans', () => {
  const app = makeApp();

  test('lists plans with pagination', async () => {
    mockQueryOLTP
      .mockResolvedValueOnce({
        rows: [{ id: TEST_PLAN_ID, description: 'Test', status: 'proposed', item_count: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }],
        rowCount: 1, command: 'SELECT', oid: 0, fields: [],
      })
      .mockResolvedValueOnce({ rows: [{ total: 1 }], rowCount: 1, command: 'SELECT', oid: 0, fields: [] });

    const res = await request(app)
      .get('/admin/story-builder/plans')
      .query({ limit: '10', offset: '0' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.plans.length).toBe(1);
    expect(res.body.data.total).toBe(1);
  });
});

describe('GET /admin/story-builder/plans/:id', () => {
  const app = makeApp();

  test('returns 404 for non-existent plan', async () => {
    mockQueryOLTP.mockResolvedValueOnce({ rows: [], rowCount: 0, command: 'SELECT', oid: 0, fields: [] });

    const res = await request(app)
      .get(`/admin/story-builder/plans/${TEST_PLAN_ID}`);

    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });

  test('returns plan details', async () => {
    mockQueryOLTP.mockResolvedValueOnce({
      rows: [{ id: TEST_PLAN_ID, description: 'Test', plan_json: MOCK_PLAN, status: 'proposed', feedback_log: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString() }],
      rowCount: 1, command: 'SELECT', oid: 0, fields: [],
    });

    const res = await request(app)
      .get(`/admin/story-builder/plans/${TEST_PLAN_ID}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.id).toBe(TEST_PLAN_ID);
  });
});

describe('PUT /admin/story-builder/plans/:id', () => {
  const app = makeApp();

  test('returns 400 for missing plan', async () => {
    const res = await request(app)
      .put(`/admin/story-builder/plans/${TEST_PLAN_ID}`)
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('updates a plan', async () => {
    mockQueryOLTP.mockResolvedValueOnce({
      rows: [{ status: 'proposed', updated_at: '2026-09-06T00:00:00.000Z' }],
      rowCount: 1, command: 'SELECT', oid: 0, fields: [],
    }).mockResolvedValueOnce({
      rows: [{ id: TEST_PLAN_ID }],
      rowCount: 1, command: 'UPDATE', oid: 0, fields: [],
    });

    const res = await request(app)
      .put(`/admin/story-builder/plans/${TEST_PLAN_ID}`)
      .send({ plan: MOCK_PLAN, status: 'approved' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('approved');
  });

  test('approves a plan and returns updated status', async () => {
    mockQueryOLTP.mockResolvedValueOnce({
      rows: [{ status: 'proposed', updated_at: '2026-09-06T00:00:00.000Z' }],
      rowCount: 1, command: 'SELECT', oid: 0, fields: [],
    }).mockResolvedValueOnce({
      rows: [{ id: TEST_PLAN_ID, plan_json: MOCK_PLAN }],
      rowCount: 1, command: 'UPDATE', oid: 0, fields: [],
    });

    const res = await request(app)
      .put(`/admin/story-builder/plans/${TEST_PLAN_ID}`)
      .send({ plan: MOCK_PLAN, status: 'approved' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('approved');
  });
});

describe('PUT /admin/story-builder/plans/:id status transitions (M54)', () => {
  const app = makeApp();

  const REVISION = '2026-09-06 00:00:00.123456+00';
  const EDITED_PLAN = { ...MOCK_PLAN, description: 'Edited after review' };

  const put = (from: string, body: Record<string, unknown> = {}) => {
    mockQueryOLTP.mockReset();
    mockQueryOLTP.mockResolvedValueOnce({
      rows: [{ status: from, plan_json: { ...MOCK_PLAN, status: from }, updated_at: REVISION }],
      rowCount: 1, command: 'SELECT', oid: 0, fields: [],
    }).mockResolvedValueOnce({
      rows: [{ id: TEST_PLAN_ID }],
      rowCount: 1, command: 'UPDATE', oid: 0, fields: [],
    });
    return request(app)
      .put(`/admin/story-builder/plans/${TEST_PLAN_ID}`)
      .send({ plan: MOCK_PLAN, ...body });
  };

  test.each([
    ['draft', 'proposed'],
    ['proposed', 'approved'],
    ['approved', 'approved'],
  ])('allows %s → %s', async (from, to) => {
    const res = await put(from, { status: to });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe(to);
  });

  test.each([
    ['proposed', 'verified'],
    ['proposed', 'failed'],
    ['proposed', 'staging'],
    ['proposed', 'bogus'],
    ['approved', 'proposed'],
    ['approved', 'staged'],
    ['failed', 'approved'],
    ['failed', 'failed'],
    ['migrated', 'verified'],
    ['rejected', 'approved'],
  ])('rejects %s → %s without writing', async (from, to) => {
    const res = await put(from, { status: to });
    expect(res.status).toBe(409);
    expect(mockQueryOLTP).toHaveBeenCalledTimes(1);
  });

  test.each(['pending', 'staging', 'migrating', 'verifying'])('rejects any edit of a %s plan', async (from) => {
    const res = await put(from);
    expect(res.status).toBe(409);
    expect(mockQueryOLTP).toHaveBeenCalledTimes(1);
  });

  test.each(['draft', 'proposed', 'approved', 'staged', 'failed'])('saving unchanged content keeps a %s plan %s', async (from) => {
    const res = await put(from);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe(from);
  });

  test.each([
    ['approved', {}],
    ['approved', { status: null }],
    ['approved', { status: 'approved' }],
    ['staged', {}],
    ['migrated', {}],
    ['failed', {}],
  ])('editing a %s plan (%j) sends it back to proposed', async (from, body) => {
    const res = await put(from, { plan: EDITED_PLAN, ...body });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('proposed');
  });

  test('rejects an approval based on an outdated revision', async () => {
    const stale = await put('proposed', { status: 'approved', revision: '2026-09-05 00:00:00+00' });
    expect(stale.status).toBe(409);
    expect(mockQueryOLTP).toHaveBeenCalledTimes(1);
    expect((await put('proposed', { status: 'approved', revision: REVISION })).status).toBe(200);
  });
});

describe('DELETE /admin/story-builder/plans/:id', () => {
  const app = makeApp();

  beforeEach(() => {
    mockDeletePlan.mockReset();
  });

  test('returns 404 for non-existent plan', async () => {
    mockDeletePlan.mockRejectedValueOnce(
      new GraphIntakeValidationError(`Plan not found: ${TEST_PLAN_ID}`),
    );

    const res = await request(app)
      .delete(`/admin/story-builder/plans/${TEST_PLAN_ID}`);

    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });

  test('deletes a plan', async () => {
    mockDeletePlan.mockResolvedValueOnce({
      planId: TEST_PLAN_ID,
      status: 'proposed',
      deltaPruned: false,
      annotationCount: 0,
    });

    const res = await request(app)
      .delete(`/admin/story-builder/plans/${TEST_PLAN_ID}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.deleted).toBe(true);
  });
});

