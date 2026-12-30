// #183: players may only change balances, time blocks, location and flags through game flows, so the /player
// routes that wrote client-supplied values must stay gone.
import { describe, test, expect, jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';

const mockQuery = jest.fn<any>(async () => ({ rows: [], rowCount: 0 }));

jest.mock('../../src/middleware/auth.js', () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    req.userId = 'a1830000-0000-4000-8000-000000000001';
    next();
  },
}));
jest.mock('@las-flores/infra', () => ({
  queryOLTP: mockQuery,
  queryOLAP: mockQuery,
  withOLTPTransaction: (fn: any) => fn({ query: mockQuery }),
  getCache: async () => null,
  setCache: async () => undefined,
  deleteCache: async () => undefined,
}));
jest.mock('../../src/routes/location.js', () => ({ assembleScenePayload: async () => null }));

import { playerRouter } from '../../src/routes/player.js';

const app = express();
app.use(express.json());
app.use('/player', playerRouter);

describe('client-supplied player state', () => {
  test.each([
    ['/player/update', { credits: 999999, gold_credits: 999999, time_blocks: 48 }],
    ['/player/set-flag', { key: 'met_aria', value: true }],
    ['/player/spend-time-blocks', { amount: 0.5 }],
  ])('POST %s does not exist and writes nothing', async (url, body) => {
    const res = await request(app).post(url).send(body);
    expect(res.status).toBe(404);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('the router itself is mounted', async () => {
    await request(app).get('/player/state');
    expect(mockQuery).toHaveBeenCalled();
  });
});
