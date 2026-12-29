// SC-510 mount smoke: auth gate + handler wiring, with the Pg adapters stubbed (no DB/Redis).
import { createHash } from 'node:crypto';
import { describe, expect, test, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { DIALOGUE_SCHEMA_VERSION, stringifyDialogueArtifact } from '@las-flores/api-contracts';

const existingGameId = 'c3000000-0000-4000-8000-000000000004';
const dlgPayload = stringifyDialogueArtifact({
  dialogue: {
    schema_version: DIALOGUE_SCHEMA_VERSION,
    slug: 'd1',
    title: 'D1',
    start_node_id: 'n1',
    nodes: {
      n1: { id: 'n1', type: 'character', speaker_id: 'hana', text: 'Hi', choices: [{ id: 'c1', text: 'Go', next_node_id: 'n2', effects: { flag_set: { f_ok: true } } }] },
      n2: { id: 'n2', type: 'narrator', text: 'Done', is_end: true },
    },
  },
  flags: ['f_ok'],
});
const dlgArtifactId = createHash('sha256').update(dlgPayload).digest('hex');
const run = { gameId: existingGameId, playerId: 'player-1', status: 'active' };
const txSpy = jest.fn();
const progressUpsertSpy = jest.fn();
const relPutSpy = jest.fn();

jest.mock('@las-flores/db', () => ({
  // Bridge maps legacy users.id -> identity player id; the fake auth user is already 'player-1'.
  PgPlayerIdentityBridge: class {
    resolvePlayerId = async (userId: string) => userId;
  },
  PgRevisionReader: class {
    getActive = async () => ({ revision_id: 'r1', flipped_at: '2026-01-01T00:00:00.000Z' });
    getRevision = async (id: string) =>
      id === 'r1'
        ? { revision_id: 'r1', manifest: { entries: [{ artifact_type: 'dialogue', name: 'd1', artifact_id: dlgArtifactId }] } }
        : undefined;
  },
  PgGameRepository: class {
    startGame = async () => ({ gameId: 'g1' });
    getGame = async (_p: string, g: string) => (g === existingGameId ? { gameId: g, playerId: 'player-1', createdAt: new Date() } : undefined);
    assertPlayable = async () => undefined;
    recordEnding = async () => undefined;
    listRuns = async () => [run];
    getActiveRun = async () => run;
    completeRun = async (_p: string, _g: string, canon: boolean) => ({ ...run, status: 'completed', canon });
    abandonRun = async () => ({ ...run, status: 'abandoned' });
  },
  PgGameFlagRepository: class {
    getTrueFlags = async () => new Set<string>();
    setFlag = async () => 'set';
  },
  PgRelationshipRepository: class {
    listForGame = async () => [];
  },
  PgDialogueProgressRepository: class {
    get = async () => undefined;
    getGameVars = async () => ({ state: {}, stats: {}, storyBeat: null });
    upsert = async (input: unknown) => {
      progressUpsertSpy(input);
    };
  },
  PgResolutionRepository: class {},
  PgArtifactReader: class {
    get = async (id: string) =>
      id === dlgArtifactId
        ? {
            artifact: {
              artifact_id: dlgArtifactId,
              artifact_type: 'dialogue',
              content_hash: dlgArtifactId,
              manifest_version: 1,
              name: 'd1',
              created_at: '2026-01-01T00:00:00.000Z',
              size_bytes: Buffer.byteLength(dlgPayload, 'utf8'),
              dependencies: [],
            },
            payload: dlgPayload,
          }
        : undefined;
  },
  PgStoryThreadRepository: class {},
  PgEndingCodexRepository: class {
    list = async () => [{ playerId: 'player-1', characterId: 'hana', endingId: 'hana_friend', firstUnlockedAt: '2026-01-01T00:00:00.000Z' }];
  },
  pgWorldPorts: () => ({
    clock: { get: async () => ({ day: 5, timeBlocks: 12 }) },
    relationships: {
      get: async () => ({
        gameId: existingGameId,
        characterId: 'hana',
        trust: 10,
        familiarity: 50,
        alignment: 0,
        tension: 20,
        debt: 0,
        visibility: 15,
        status: 'acquaintance',
        posture: 'guarded',
        dailyVibe: 'calm',
        memory: [],
        flags: {},
        lastEncounterDay: 1,
        lastDecayDay: null,
      }),
      listForGame: async () => [],
      put: async (r: unknown) => {
        relPutSpy(r);
      },
    },
  }),
  withOLTPTransaction: async (fn: (c: { query: () => Promise<{ rows: unknown[]; rowCount: number }> }) => unknown) => {
    txSpy();
    return fn({ query: async () => ({ rows: [], rowCount: 0 }) });
  },
}));
jest.mock('../../src/services/dialogueSpeakers.js', () => ({
  resolveSpeakersBySlug: async (slugs: string[]) => Object.fromEntries(slugs.map((s) => [s, { id: 'uuid-hana', name: 'Hana' }])),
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
  test('scene and dialogue routes for an unknown game are 404, and missing X-Revision-Id is 400', async () => {
    const gid = 'c3000000-0000-4000-8000-000000000003';
    expect((await request(app).get(`/runtime/games/${gid}/scenes/s1`).set('authorization', 'x').set('x-revision-id', 'r1')).status).toBe(404);
    expect((await request(app).get(`/runtime/games/${gid}/dialogues/d1`).set('authorization', 'x').set('x-revision-id', 'r1')).status).toBe(404);
    expect((await request(app).get(`/runtime/games/${gid}/dialogues/d1`).set('authorization', 'x')).status).toBe(400);
    expect((await request(app).post(`/runtime/games/${gid}/dialogues/d1/choose`).set('authorization', 'x').set('x-revision-id', 'r1').send({ choiceId: 'c1' })).status).toBe(404);
    expect((await request(app).post(`/runtime/games/${gid}/dialogues/d1/choose`).set('authorization', 'x').set('x-revision-id', 'r1').send({})).status).toBe(400);
  });
  test('existing game exercises dialogue GET + transactional POST /choose through mounted router', async () => {
    const getRes = await request(app).get(`/runtime/games/${existingGameId}/dialogues/d1`).set('authorization', 'x').set('X-rEvIsIoN-iD', 'r1');
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.currentNode.id).toBe('n1');
    expect(getRes.body.data.speakers).toEqual({ hana: { id: 'uuid-hana', name: 'Hana' } });

    const chooseRes = await request(app)
      .post(`/runtime/games/${existingGameId}/dialogues/d1/choose`)
      .set('authorization', 'x')
      .set('x-revision-id', 'r1')
      .send({ choiceId: 'c1' });
    expect(chooseRes.status).toBe(200);
    expect(chooseRes.body.data.nextNode.id).toBe('n2');
    expect(txSpy).toHaveBeenCalledTimes(1);
    expect(progressUpsertSpy).toHaveBeenCalledWith(expect.objectContaining({ currentNodeId: 'n2', revisionId: 'r1' }));
  });
  test('endings GET and hangout POST are mounted through the router', async () => {
    const endingsRes = await request(app).get('/runtime/endings').set('authorization', 'x');
    expect(endingsRes.status).toBe(200);
    expect(endingsRes.body.data.endings).toEqual([
      expect.objectContaining({ characterId: 'hana', endingId: 'hana_friend' }),
    ]);

    const hangoutRes = await request(app)
      .post(`/runtime/games/${existingGameId}/hangout`)
      .set('authorization', 'x')
      .send({ character_id: 'hana', familiarity_delta: 2, daily_vibe: 'warm' });
    expect(hangoutRes.status).toBe(200);
    expect(hangoutRes.body.data.relationship).toEqual({ familiarity: 52, dailyVibe: 'warm' });
    expect(relPutSpy).toHaveBeenCalledWith(expect.objectContaining({ familiarity: 52, dailyVibe: 'warm' }));
  });
  test('run lifecycle routes are mounted; the owner id is not sent and canon must be explicit', async () => {
    const auth = (r: request.Test) => r.set('authorization', 'x');
    const { playerId: _p, ...view } = run;
    expect((await auth(request(app).get('/runtime/games'))).body.data).toEqual({ runs: [view] });
    expect((await auth(request(app).get('/runtime/games/active'))).body.data).toEqual({ run: view });
    const complete = (body: object) => auth(request(app).post(`/runtime/games/${existingGameId}/complete`)).send(body);
    expect((await complete({ ending: 'camila_santander_lover' })).status).toBe(400);
    expect((await complete({ canon: true })).body.data.run).toEqual({ ...view, status: 'completed', canon: true });
    expect((await auth(request(app).post(`/runtime/games/${existingGameId}/abandon`))).body.data.run.status).toBe('abandoned');
  });
});
