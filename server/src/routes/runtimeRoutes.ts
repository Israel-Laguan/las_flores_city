// SC-510: thin Express mount for the framework-free runtime handlers (api/runtime/src/serve).
// Auth: legacy authMiddleware supplies req.userId, mapped to an identity.players id (PgPlayerIdentityBridge) and passed on as the handler's playerId.
import express, { type Response } from 'express';
import {
  RevisionScopedLookup, createDialogueChoiceHandler, createDialogueHandler, createEndingsHandler,
  createGameHandler, createHangoutOutcomeHandler, createLocationScenesHandler, createSceneHandler, createSessionHandler,
  type HandlerRequest, type HandlerResponse,
} from '@las-flores/api-runtime';
import {
  PgArtifactReader, PgDialogueProgressRepository, PgEndingCodexRepository, PgGameFlagRepository,
  PgGameRepository, PgPlayerIdentityBridge, PgResolutionRepository, PgRevisionReader, PgStoryThreadRepository,
  pgWorldPorts, withOLTPTransaction,
} from '@las-flores/db';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';

export function createRuntimeRouter(): express.Router {
  const identity = new PgPlayerIdentityBridge();
  const games = new PgGameRepository();
  const revisions = new PgRevisionReader();
  const flags = new PgGameFlagRepository();
  const progress = new PgDialogueProgressRepository();
  const resolutions = new PgResolutionRepository();
  const lookup = new RevisionScopedLookup({ revisions, artifacts: new PgArtifactReader() });
  const handlers = {
    session: createSessionHandler({ revisions }),
    game: createGameHandler({ games }),
    scene: createSceneHandler({ games, flags, threads: new PgStoryThreadRepository(), lookup, resolutions }),
    locationScenes: createLocationScenesHandler({ games, lookup }),
    dialogue: createDialogueHandler({ games, flags, progress, lookup }),
    dialogueChoice: createDialogueChoiceHandler({
      games,
      lookup,
      ports: { flags, progress },
      runInTransaction: (fn) =>
        withOLTPTransaction((client) => {
          const q = client.query.bind(client) as never;
          return fn({
            flags: new PgGameFlagRepository(q),
            progress: new PgDialogueProgressRepository(q),
            world: pgWorldPorts(q),
          });
        }),
    }),
    endings: createEndingsHandler({ endings: new PgEndingCodexRepository() }),
    hangout: createHangoutOutcomeHandler({
      games,
      runInTransaction: (fn) =>
        withOLTPTransaction((client) => {
          const world = pgWorldPorts(client.query.bind(client) as never);
          return fn({ clock: world.clock, relationships: world.relationships });
        }),
    }),
  };

  const mount = (h: (r: HandlerRequest) => Promise<HandlerResponse>): express.RequestHandler => async (req: AuthRequest, res: Response) => {
    try {
      const out = await h({
        playerId: await identity.resolvePlayerId(req.userId as string),
        params: req.params as Record<string, string>,
        headers: req.headers,
        body: req.body as Record<string, unknown> | undefined,
      });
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
  router.get('/games/:gameId/locations/:locationId/scenes', mount(handlers.locationScenes));
  router.get('/games/:gameId/dialogues/:slug', mount(handlers.dialogue));
  router.post('/games/:gameId/dialogues/:slug/choose', mount(handlers.dialogueChoice));
  router.post('/games/:gameId/hangout', mount(handlers.hangout));
  router.get('/endings', mount(handlers.endings));
  return router;
}
