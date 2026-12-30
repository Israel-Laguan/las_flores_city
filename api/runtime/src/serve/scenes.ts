// SC-510 / SC-507: GET /runtime/games/:gameId/scenes/:slug, resolved for this player's game flags
// against the revision the client pinned in X-Revision-Id. Never falls back to the active revision (R10/R12).
import { isUuid } from '@las-flores/api-contracts';
import { interruptingThreads } from '../effects/inbox.js';
import type { StoryThreadStore } from '../effects/ports.js';
import { ArtifactLookupError, type RevisionScopedLookup } from '../resolve/lookup.js';
import { applyPinnedCast, extractPinnedCast, resolvePlayerScene } from '../resolve/scene.js';
import { extractRevisionPin } from '../session/pin.js';
import { flagsForGame } from '../state/in-memory.js';
import { RunConflictError, type GameFlagRepository, type GameRepository, type ResolutionRepository } from '../state/ports.js';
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
        const { resolutions } = deps;
        const entry = { playerId: req.playerId, gameId, sceneSlug: slug, artifactId: resolvedArtifactId, revisionId, pinnedCast };
        const existingCast = async (): Promise<Record<string, string> | undefined> => {
          const existing = await resolutions.get(req.playerId, gameId);
          return existing?.sceneSlug === slug && existing.revisionId === revisionId ? existing.pinnedCast : undefined;
        };
        let committedCast: Record<string, string> | undefined;
        try {
          if (resolutions.pinIfUnpinned) committedCast = (await resolutions.pinIfUnpinned(entry)).pinnedCast;
          else {
            committedCast = await existingCast();
            if (!committedCast) await resolutions.upsert(entry);
          }
        } catch (err) {
          // A run that is over can still be looked at; entering a scene just leaves no trace in it.
          if (!(err instanceof RunConflictError)) throw err;
          committedCast = await existingCast();
        }
        if (committedCast) {
          pinnedCast = committedCast;
          resolved = { ...resolved, scene: applyPinnedCast(resolved.scene, pinnedCast) };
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

// SC-E9 P0a: GET /runtime/games/:gameId/locations/:locationId/scenes. The legacy client knows a location's
// UUID (`public.scenes.id`); runtime scenes are addressed by slug and point back via `SceneDef.location`.
// Returns the slugs (sorted) of the pinned revision's scenes at that location; an empty list is not an error.
export const createLocationScenesHandler = (deps: {
  games: Pick<GameRepository, 'getGame'>;
  lookup: Pick<RevisionScopedLookup, 'listScenes'>;
  telemetry?: RuntimeTelemetry;
}) => {
  // Revisions are immutable, so the location index never goes stale.
  // shortcut: unbounded per-process cache, fine for the handful of published revisions; add LRU if revisions get frequent
  const byRevision = new Map<string, Promise<Map<string, string[]>>>();
  const indexFor = (revisionId: string): Promise<Map<string, string[]>> => {
    let index = byRevision.get(revisionId);
    if (!index) {
      index = deps.lookup.listScenes(revisionId).then((scenes) => {
        const m = new Map<string, string[]>();
        for (const { scene } of scenes) {
          const location = scene.base.location.toLowerCase(); // UUIDs keep the case they were authored in
          m.set(location, [...(m.get(location) ?? []), scene.scene_slug]);
        }
        for (const slugs of m.values()) slugs.sort();
        return m;
      });
      index.catch(() => byRevision.delete(revisionId)); // never cache a failure
      byRevision.set(revisionId, index);
    }
    return index;
  };

  return async (req: HandlerRequest): Promise<HandlerResponse> => {
    const { gameId, locationId } = req.params ?? {};
    const revisionId = extractRevisionPin(req.headers);
    if (!gameId || !isUuid(gameId)) return fail(400, 'invalid gameId');
    if (!locationId || !isUuid(locationId)) return fail(400, 'invalid locationId');
    if (!revisionId) return fail(400, 'missing X-Revision-Id header');
    if ((await deps.games.getGame(req.playerId, gameId)) === undefined) return fail(404, 'game not found');
    try {
      return ok({ scenes: (await indexFor(revisionId)).get(locationId.toLowerCase()) ?? [] });
    } catch (err) {
      if (err instanceof ArtifactLookupError) {
        (deps.telemetry ?? noopTelemetry).record({
          type: 'lookup_error', code: err.code, revisionId, artifactType: err.artifactType, artifactName: err.artifactName,
        });
        return fail(LOOKUP_STATUS[err.code], err.code);
      }
      throw err;
    }
  };
};
