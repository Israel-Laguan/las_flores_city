// SC-510 / SC-507: GET /runtime/games/:gameId/scenes/:slug, resolved for this player's game flags
// against the revision the client pinned in X-Revision-Id. Never falls back to the active revision (R10/R12).
import { isUuid } from '@las-flores/api-contracts';
import { interruptingThreads } from '../effects/inbox.js';
import type { StoryThreadStore } from '../effects/ports.js';
import { ArtifactLookupError, type RevisionScopedLookup } from '../resolve/lookup.js';
import { applyPinnedCast, extractPinnedCast, resolvePlayerScene } from '../resolve/scene.js';
import { extractRevisionPin } from '../session/pin.js';
import { flagsForGame } from '../state/in-memory.js';
import type { GameFlagRepository, GameRepository, ResolutionRepository } from '../state/ports.js';
import { noopTelemetry, type RuntimeTelemetry } from '../telemetry/metrics.js';
import { fail, ok, type HandlerRequest, type HandlerResponse } from './http.js';

const LOOKUP_STATUS: Record<ArtifactLookupError['code'], number> = {
  revision_missing: 409, artifact_not_in_revision: 404, artifact_missing: 500, artifact_corrupt: 500,
};

export type SceneLookup =
  | (Pick<RevisionScopedLookup, 'getSceneWithId'> & Partial<Pick<RevisionScopedLookup, 'getScene' | 'get'>>)
  | (Pick<RevisionScopedLookup, 'getScene' | 'get'> & { getSceneWithId?: undefined });

export const createSceneHandler = (deps: {
  games: Pick<GameRepository, 'getGame'>;
  flags: GameFlagRepository;
  threads: Pick<StoryThreadStore, 'listForGame'>;
  lookup: SceneLookup;
  resolutions?: ResolutionRepository;
  telemetry?: RuntimeTelemetry;
}) =>
  async (req: HandlerRequest): Promise<HandlerResponse> => {
    const start = performance.now();
    const { gameId, slug } = req.params ?? {};
    const revisionId = extractRevisionPin(req.headers);
    if (!gameId || !isUuid(gameId)) return fail(400, 'invalid gameId');
    if (!slug) return fail(400, 'missing scene slug');
    if (!revisionId) return fail(400, 'missing X-Revision-Id header');
    if ((await deps.games.getGame(req.playerId, gameId)) === undefined) return fail(404, 'game not found');
    try {
      let scene: Awaited<ReturnType<RevisionScopedLookup['getScene']>>['scene'];
      let resolvedArtifactId: string | undefined;
      if (deps.lookup.getSceneWithId) {
        const withId = await deps.lookup.getSceneWithId(revisionId, slug);
        scene = withId.payload.scene;
        resolvedArtifactId = withId.artifactId;
      } else {
        scene = (await deps.lookup.getScene(revisionId, slug)).scene;
        if (deps.resolutions) {
          resolvedArtifactId = (await deps.lookup.get(revisionId, 'scene', slug)).artifact.artifact_id;
        }
      }
      let resolved = await resolvePlayerScene(scene, req.playerId, flagsForGame(deps.flags, gameId));
      let pinnedCast = extractPinnedCast(resolved.scene);
      if (deps.resolutions && resolvedArtifactId !== undefined) {
        const candidateCast = pinnedCast;
        if (deps.resolutions.pinIfUnpinned) {
          const committed = await deps.resolutions.pinIfUnpinned({
            playerId: req.playerId,
            gameId,
            sceneSlug: slug,
            artifactId: resolvedArtifactId,
            revisionId,
            pinnedCast: candidateCast,
          });
          pinnedCast = committed.pinnedCast;
          resolved = { ...resolved, scene: applyPinnedCast(resolved.scene, pinnedCast) };
        } else {
          const existing = await deps.resolutions.get(req.playerId, gameId);
          if (existing && existing.sceneSlug === slug && existing.revisionId === revisionId) {
            pinnedCast = existing.pinnedCast;
            resolved = { ...resolved, scene: applyPinnedCast(resolved.scene, pinnedCast) };
          } else {
            await deps.resolutions.upsert({
              playerId: req.playerId,
              gameId,
              sceneSlug: slug,
              artifactId: resolvedArtifactId,
              revisionId,
              pinnedCast,
            });
          }
        }
      }
      deps.telemetry?.record({
        type: 'scene_resolved',
        gameId,
        sceneSlug: slug,
        revisionId,
        durationMs: performance.now() - start,
      });
      return ok({ ...resolved, pinnedCast, interruptingThreads: await interruptingThreads(deps.threads, gameId) });
    } catch (err) {
      if (err instanceof ArtifactLookupError) {
        (deps.telemetry ?? noopTelemetry).record({
          type: 'lookup_error',
          code: err.code,
          revisionId,
          artifactType: err.artifactType,
          artifactName: err.artifactName,
        });
        return fail(LOOKUP_STATUS[err.code], err.code);
      }
      throw err;
    }
  };
