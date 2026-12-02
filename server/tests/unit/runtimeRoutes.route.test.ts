// SC-510 mount smoke: auth gate + handler wiring, with the Pg adapters stubbed (no DB/Redis).
import { describe, expect, test, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

jest.mock('@las-flores/db', () => ({
  PgRevisionReader: class { getActive = async () => ({ revision_id: 'r1', flipped_at: '2026-01-01T00:00:00.000Z' }); },
  PgGameRepository: class { startGame = async () => ({ gameId: 'g1' }); getGame = async () => undefined; },
  PgGameFlagRepository: class {},
  PgArtifactReader: class {},
  PgStoryThreadRepository: class {},
}));
jest.mock('../../src/middleware/auth.js', () => ({
  authMiddleware: (req: { headers: Record<string, string>; userId?: string }, res: { status(n: number): { json(b: unknown): void } }, next: () => void) => {
    if (!req.headers.authorization) return res.status(401).json({ success: false, error: 'unauthorized' });
    req.userId = 'player-1';
    next();
  },
}));

import { createRuntimeRouter } from '../../src/routes/runtimeRoutes.js';

const app = express().use(express.json()).use('/runtime', createRuntimeRouter());

describe('runtime routes', () => {
  test('401 without auth', async () => {
    expect((await request(app).post('/runtime/sessions')).status).toBe(401);
  });
  test('sessions and games are wired through the handlers', async () => {
    const s = await request(app).post('/runtime/sessions').set('authorization', 'x');
    expect(s.body).toEqual({ success: true, data: { revisionId: 'r1', flippedAt: '2026-01-01T00:00:00.000Z' }, timestamp: expect.any(String) });
    const g = await request(app).post('/runtime/games').set('authorization', 'x');
    expect([g.status, g.body.data]).toEqual([201, { gameId: 'g1' }]);
  });
  test('scene for an unknown game is 404', async () => {
    const r = await request(app).get('/runtime/games/c3000000-0000-4000-8000-000000000003/scenes/s1').set('authorization', 'x').set('x-revision-id', 'r1');
    expect(r.status).toBe(404);
  });
});
