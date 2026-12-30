// SC-510: thin Express mount for the framework-free runtime handlers (api/runtime/src/serve).
// Auth: legacy authMiddleware supplies req.userId, mapped to an identity.players id (PgPlayerIdentityBridge) and passed on as the handler's playerId.
import { deleteCache, invalidatePattern } from '@las-flores/infra';
import express, { type Response } from 'express';
import {
  RevisionScopedLookup, createDialogueChoiceHandler, createDialogueHandler, createEndingsHandler,
  createAbandonGameHandler, createActiveGameHandler, createCompleteGameHandler, createGameHandler, createHangoutOutcomeHandler,
  createListGamesHandler, createLocationScenesHandler, createSceneHandler, createSessionHandler,
  type ApplyDialogueChoiceResult, type HandlerRequest, type HandlerResponse,
} from '@las-flores/api-runtime';
import {
  PgArtifactReader, PgDialogueProgressRepository, PgEndingCodexRepository, PgGameFlagRepository,
  PgGameRepository, PgPlayerIdentityBridge, PgRelationshipRepository, PgResolutionRepository, PgRevisionReader, PgStoryThreadRepository,
  pgWorldPorts, withOLTPTransaction,
} from '@las-flores/db';
import { PlayerStateRepository } from '../database/repositories/PlayerStateRepository.js';
import { lastRunDay } from '../database/repositories/RunClock.js';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';
import { resolveSpeakersBySlug } from '../services/dialogueSpeakers.js';
import { invalidateCaches } from './comms.js';
import { userStateCacheKey } from './player-helpers.js';
import { afterRuntimeRewards, runtimeRewards } from '../services/runtimeRewards.js';

/** What the phone apps and the map cache per player describes the current run: drop it when a run starts or ends. */
const clearRunCaches = (userId: string) => Promise.all([invalidateCaches(userId), invalidatePattern(`user:location:${userId}:*`)]);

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
    // A dialogue left open must not go on in the next run: it would also skip the effects of its opening node.
    game: (userId: string) => createGameHandler({ games: {
      startGame: (playerId) => withOLTPTransaction(async (client) => {
        const started = await new PgGameRepository(client.query.bind(client) as never).startGame(playerId);
        await PlayerStateRepository.clearDialogueAndSimulation(client, userId);
        return started;
      }),
    } }),
    listGames: createListGamesHandler({ games }),
    activeGame: createActiveGameHandler({ games }),
    completeGame: createCompleteGameHandler({ games }),
    abandonGame: createAbandonGameHandler({ games }),
    scene: createSceneHandler({ games, flags, threads: new PgStoryThreadRepository(), lookup, resolutions }),
    locationScenes: createLocationScenesHandler({ games, lookup }),
    dialogue: createDialogueHandler({ games, flags, progress, lookup, relationships: new PgRelationshipRepository(), speakers: resolveSpeakersBySlug }),
    // Built per request: rewards go to the legacy user, whom the handler itself never sees.
    dialogueChoice: (userId: string) => createDialogueChoiceHandler({
      games,
      lookup,
      ports: { runs: games, flags, progress },
      lastDay: lastRunDay(),
      runInTransaction: (fn) =>
        withOLTPTransaction((client) => {
          const q = client.query.bind(client) as never;
          return fn({
            runs: new PgGameRepository(q),
            flags: new PgGameFlagRepository(q),
            progress: new PgDialogueProgressRepository(q),
            world: pgWorldPorts(q),
            rewards: runtimeRewards(client, userId),
          });
        }),
    }),
    endings: createEndingsHandler({ endings: new PgEndingCodexRepository() }),
    hangout: createHangoutOutcomeHandler({
      games,
      runInTransaction: (fn) =>
        withOLTPTransaction((client) => {
          const q = client.query.bind(client) as never;
          const world = pgWorldPorts(q);
          return fn({ runs: new PgGameRepository(q), clock: world.clock, relationships: world.relationships });
        }),
    }),
  };

  const mount = (h: (r: HandlerRequest, userId: string) => Promise<HandlerResponse>): express.RequestHandler => async (req: AuthRequest, res: Response) => {
    try {
      const out = await h({
        playerId: await identity.resolvePlayerId(req.userId as string),
        params: req.params as Record<string, string>,
        headers: req.headers,
        body: req.body as Record<string, unknown> | undefined,
      }, req.userId as string);
      res.status(out.status).json(out.body);
    } catch (err) {
      console.error('[runtime] handler failed', err);
      res.status(500).json({ success: false, error: 'Internal server error', timestamp: new Date().toISOString() });
    }
  };

  const settling = (h: (r: HandlerRequest, userId: string) => Promise<HandlerResponse>) => mount(async (r, userId) => {
    const out = await h(r, userId);
    if (out.status < 300) await clearRunCaches(userId);
    return out;
  });

  const router = express.Router();
  router.use(authMiddleware);
  router.post('/sessions', mount(handlers.session));
  router.post('/games', settling((r, userId) => handlers.game(userId)(r)));
  router.get('/games', mount(handlers.listGames));
  router.get('/games/active', mount(handlers.activeGame));
  router.post('/games/:gameId/complete', settling(handlers.completeGame));
  router.post('/games/:gameId/abandon', settling(handlers.abandonGame));
  router.get('/games/:gameId/scenes/:slug', mount(handlers.scene));
  router.get('/games/:gameId/locations/:locationId/scenes', mount(handlers.locationScenes));
  router.get('/games/:gameId/dialogues/:slug', mount(handlers.dialogue));
  router.post('/games/:gameId/dialogues/:slug/choose', mount(async (r, userId) => {
    const out = await handlers.dialogueChoice(userId)(r);
    if (out.status === 200) {
      const { data } = out.body as { data: Partial<ApplyDialogueChoiceResult> };
      await afterRuntimeRewards(userId, r.params?.slug ?? '', data);
      if (data.runEnding || data.runEnded) await clearRunCaches(userId);
      else await deleteCache(userStateCacheKey(userId)); // flags, state and beat show there too
    }
    return out;
  }));
  router.post('/games/:gameId/hangout', mount(handlers.hangout));
  router.get('/endings', mount(handlers.endings));
  return router;
}
