// SC-505 / SC-506 / SC-510: Dialogue serving & choice application handlers.
// Requires X-Revision-Id; never falls back to active revision (R10/R12).

import { isOpen, isUuid } from '@las-flores/api-contracts';
import {
  DialogueChoiceError,
  applyDialogueChoice,
  type ApplyDialogueChoiceInput,
  getAvailableChoices,
  dialogueCursor,
  loadGateContext,
  type DialogueEffectPorts,
} from '../resolve/dialogue.js';
import { ArtifactLookupError, type RevisionScopedLookup } from '../resolve/lookup.js';
import type { RelationshipStore } from '../effects/ports.js';
import { extractRevisionPin } from '../session/pin.js';
import { RunConflictError, type DialogueProgressRepository, type GameFlagRepository, type GameRepository } from '../state/ports.js';
import { noopTelemetry, type RuntimeTelemetry } from '../telemetry/metrics.js';
import { fail, ok, type HandlerRequest, type HandlerResponse } from './http.js';

const LOOKUP_STATUS: Record<ArtifactLookupError['code'], number> = {
  revision_missing: 409,
  artifact_not_in_revision: 404,
  artifact_missing: 500,
  artifact_corrupt: 500,
};

const CHOICE_STATUS: Record<DialogueChoiceError['code'], number> = {
  dialogue_unavailable: 409,
  node_not_found: 404,
  node_condition_unmet: 409,
  choice_not_on_node: 400,
  choice_condition_unmet: 409,
  target_node_not_found: 500,
  target_condition_unmet: 409,
  cursor_mismatch: 409,
  insufficient_time_blocks: 403,
  vault_item_missing: 500,
  world_ports_required: 500,
};

export const createDialogueHandler = (deps: {
  games: Pick<GameRepository, 'getGame'>;
  flags: Pick<GameFlagRepository, 'getTrueFlags'>;
  progress: Pick<DialogueProgressRepository, 'get' | 'getGameVars'>;
  /** Needed for relationship gates; without it they never match. */
  relationships?: Pick<RelationshipStore, 'listForGame'>;
  lookup: Pick<RevisionScopedLookup, 'getDialogue'>;
  /** Display data (name, portraits) per speaker slug, passed through to the client untouched. */
  speakers?: (slugs: readonly string[]) => Promise<Record<string, unknown>>;
  telemetry?: RuntimeTelemetry;
}) =>
  async (req: HandlerRequest): Promise<HandlerResponse> => {
    const start = performance.now();
    const { gameId, slug } = req.params ?? {};
    const revisionId = extractRevisionPin(req.headers);
    if (!gameId || !isUuid(gameId)) return fail(400, 'invalid gameId');
    if (!slug) return fail(400, 'missing dialogue slug');
    if (!revisionId) return fail(400, 'missing X-Revision-Id header');
    if ((await deps.games.getGame(req.playerId, gameId)) === undefined) return fail(404, 'game not found');

    try {
      const { dialogue } = await deps.lookup.getDialogue(revisionId, slug);
      const trueFlags = await deps.flags.getTrueFlags(req.playerId, gameId);
      const progress = await deps.progress.get(req.playerId, gameId, slug);
      const ctx = await loadGateContext(deps, req.playerId, gameId);
      const cursor = dialogueCursor(dialogue, progress, revisionId);
      const currentNodeId = (cursor.finished ? undefined : cursor.nodeId) ?? dialogue.start_node_id;
      const currentNode = dialogue.nodes[currentNodeId];
      // Same rule as choosing: root gates decide starts and restarts, never whether a run in progress can go on.
      const inProgress = cursor.nodeId !== undefined && !cursor.finished;
      if (!currentNode) return fail(500, 'current_node_missing');
      const availableChoices = getAvailableChoices(dialogue, currentNodeId, trueFlags, ctx);
      // Every speaker in the dialogue, so the client needs no lookup per choice.
      const speakerSlugs = [...new Set(Object.values(dialogue.nodes).flatMap((n) => (n.speaker_id ? [n.speaker_id] : [])))];
      const speakers = await deps.speakers?.(speakerSlugs);
      (deps.telemetry ?? noopTelemetry).record({
        type: 'dialogue_resolved',
        gameId,
        dialogueSlug: slug,
        revisionId,
        durationMs: performance.now() - start,
      });
      return ok({ dialogueSlug: slug, revisionId, available: inProgress || isOpen(dialogue, trueFlags, ctx), restart: cursor.finished, currentNode, availableChoices, ...(speakers ? { speakers } : {}) });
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

export const createDialogueChoiceHandler = (deps: {
  games: Pick<GameRepository, 'getGame'>;
  lookup: Pick<RevisionScopedLookup, 'getDialogue'>;
  ports: DialogueEffectPorts;
  runInTransaction?: <T>(fn: (txPorts: DialogueEffectPorts) => Promise<T>) => Promise<T>;
  telemetry?: RuntimeTelemetry;
  tierOf?: ApplyDialogueChoiceInput['tierOf'];
  lastDay?: ApplyDialogueChoiceInput['lastDay'];
}) =>
  async (req: HandlerRequest): Promise<HandlerResponse> => {
    const start = performance.now();
    const { gameId, slug } = req.params ?? {};
    const revisionId = extractRevisionPin(req.headers);
    const choiceId = typeof req.body?.choiceId === 'string' ? req.body.choiceId : undefined;
    const currentNodeId = typeof req.body?.currentNodeId === 'string' ? req.body.currentNodeId : undefined;

    if (!gameId || !isUuid(gameId)) return fail(400, 'invalid gameId');
    if (!slug) return fail(400, 'missing dialogue slug');
    if (!revisionId) return fail(400, 'missing X-Revision-Id header');
    if (!choiceId) return fail(400, 'missing choiceId');
    if ((await deps.games.getGame(req.playerId, gameId)) === undefined) return fail(404, 'game not found');

    try {
      const { dialogue } = await deps.lookup.getDialogue(revisionId, slug);
      const exec = (txPorts: DialogueEffectPorts) =>
        applyDialogueChoice(txPorts, {
          dialogue,
          playerId: req.playerId,
          gameId,
          revisionId,
          choiceId,
          currentNodeId,
          restart: req.body?.restart === true,
          tierOf: deps.tierOf,
          lastDay: deps.lastDay,
        });
      const result = deps.runInTransaction ? await deps.runInTransaction(exec) : await exec(deps.ports);
      (deps.telemetry ?? noopTelemetry).record({
        type: 'dialogue_choice_applied',
        gameId,
        dialogueSlug: slug,
        nodeId: result.previousNodeId,
        choiceId,
        revisionId,
        durationMs: performance.now() - start,
      });
      return ok(result);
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
      if (err instanceof RunConflictError) return fail(409, err.code);
      if (err instanceof DialogueChoiceError) return fail(CHOICE_STATUS[err.code], err.code);
      throw err;
    }
  };
