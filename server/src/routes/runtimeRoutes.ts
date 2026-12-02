// SC-510: thin Express mount for the framework-free runtime handlers (api/runtime/src/serve).
// Auth: legacy authMiddleware supplies req.userId, passed on as the handler's playerId.
import express, { type Response } from 'express';
import {
  RevisionScopedLookup, createGameHandler, createSceneHandler, createSessionHandler,
  type HandlerRequest, type HandlerResponse,
} from '@las-flores/api-runtime';
import { PgArtifactReader, PgGameFlagRepository, PgGameRepository, PgRevisionReader, PgStoryThreadRepository } from '@las-flores/db';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';

export function createRuntimeRouter(): express.Router {
  const games = new PgGameRepository();
  const revisions = new PgRevisionReader();
  const handlers = {
    session: createSessionHandler({ revisions }),
    game: createGameHandler({ games }),
    scene: createSceneHandler({ games, flags: new PgGameFlagRepository(), threads: new PgStoryThreadRepository(), lookup: new RevisionScopedLookup({ revisions, artifacts: new PgArtifactReader() }) }),
  };

  const mount = (h: (r: HandlerRequest) => Promise<HandlerResponse>): express.RequestHandler => async (req: AuthRequest, res: Response) => {
    try {
      const out = await h({ playerId: req.userId as string, params: req.params as Record<string, string>, headers: req.headers });
      res.status(out.status).json(out.body);
    } catch (err) {
      console.error('[runtime] handler failed', err);
      res.status(500).json({ success: false, error: 'Internal server error', timestamp: new Date().toISOString() });
    }
  };

  const router = express.Router();
  router.use(authMiddleware);
  router.post('/sessions', mount(handlers.session));
  router.post('/games', mount(handlers.game));
  router.get('/games/:gameId/scenes/:slug', mount(handlers.scene));
  return router;
}
