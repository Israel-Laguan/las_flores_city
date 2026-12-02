// SC-510: GET /runtime/games/:gameId/scenes/:slug, resolved for this player's game flags against the
// revision the client pinned in X-Revision-Id. Never falls back to the active revision (R10/R12).
import { isUuid } from '@las-flores/api-contracts';
import { interruptingThreads } from '../effects/inbox.js';
import type { StoryThreadStore } from '../effects/ports.js';
import { ArtifactLookupError, type RevisionScopedLookup } from '../resolve/lookup.js';
import { resolvePlayerScene } from '../resolve/scene.js';
import { flagsForGame } from '../state/in-memory.js';
import type { GameFlagRepository, GameRepository } from '../state/ports.js';
import { fail, ok, type HandlerRequest, type HandlerResponse } from './http.js';

const LOOKUP_STATUS: Record<ArtifactLookupError['code'], number> = {
  revision_missing: 409, artifact_not_in_revision: 404, artifact_missing: 500, artifact_corrupt: 500,
};

export const createSceneHandler = (deps: { games: Pick<GameRepository, 'getGame'>; flags: GameFlagRepository; threads: Pick<StoryThreadStore, 'listForGame'>; lookup: Pick<RevisionScopedLookup, 'getScene'> }) =>
  async (req: HandlerRequest): Promise<HandlerResponse> => {
    const { gameId, slug } = req.params ?? {};
    const header = req.headers?.['x-revision-id'];
    const revisionId = Array.isArray(header) ? header[0] : header;
    if (!gameId || !isUuid(gameId)) return fail(400, 'invalid gameId');
    if (!slug) return fail(400, 'missing scene slug');
    if (!revisionId) return fail(400, 'missing X-Revision-Id header');
    if ((await deps.games.getGame(req.playerId, gameId)) === undefined) return fail(404, 'game not found');
    try {
      const { scene } = await deps.lookup.getScene(revisionId, slug);
      const resolved = await resolvePlayerScene(scene, req.playerId, flagsForGame(deps.flags, gameId));
      return ok({ ...resolved, interruptingThreads: await interruptingThreads(deps.threads, gameId) });
    } catch (err) {
      if (err instanceof ArtifactLookupError) return fail(LOOKUP_STATUS[err.code], err.code);
      throw err;
    }
  };
