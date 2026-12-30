// api/runtime/src/index.ts
// Runtime module entry point.
// SC-204: Wire consumer of condition evaluator from contracts.

// Re-export from contracts (runtime can import contracts)
export type {
  FlagDefinition,
  FlagSemantics,
  FlagState,
  ConditionExpr,
  Artifact,
  ArtifactManifest,
  ArtifactId,
  ActiveRevision,
  Revision,
  RevisionId,
  RevisionManifest,
  RevisionReader,
} from '@las-flores/api-contracts';

export {
  flag,
  not,
  and,
  or,
  TRUE,
  FALSE,
  isConditionExpr,
  extractFlagSlugs,
  toJSON,
  fromJSON,
  equals,
  evaluate,
  evaluateWithFlagObject,
  flagSetFromObject,
  flagObjectFromSet,
} from '@las-flores/api-contracts';

// Runtime-specific flag state management
export type { RuntimeFlagState } from './flags.js';
export {
  /**
   * Get flag state for a player.
   * In practice, this would query runtime.flag_state table.
   */
  getPlayerFlagState,
  /**
   * Check if a specific flag is set for a player.
   */
  isPlayerFlagSet,
} from './flags.js';

// Legacy placeholder
export const runtimeReady = true as const;

// Scene resolution (SC-312): select + apply a compiled scene's active layers per player.
export type { ComposedScene, ConditionalLayer, PlayerScene, ResolvedScene } from '@las-flores/api-contracts';
export { resolveSceneForPlayer, selectActiveOverlays } from '@las-flores/api-contracts';
export { applyPinnedCast, extractPinnedCast, resolvePlayerScene } from './resolve/scene.js';
export type {
  ApplyDialogueChoiceInput,
  ApplyDialogueChoiceResult,
  DialogueChoiceErrorCode,
  DialogueEffectPorts,
  PlayerRewards,
} from './resolve/dialogue.js';
export {
  DialogueChoiceError,
  applyDialogueChoice,
  getAvailableChoices,
  loadGateContext,
  isNodeReachable,
  validateDialogueChoice,
} from './resolve/dialogue.js';

// Revision-scoped artifact lookup + pool-line resolution (SC-M3 T2 / SC-502)
export type { ArtifactReader, StoredArtifact } from '@las-flores/api-contracts';
export type { LookupErrorCode, LookupSources, RevisionManifestReader } from './resolve/lookup.js';
export { ArtifactLookupError, RevisionScopedLookup } from './resolve/lookup.js';
export type { ResolveCharacterLineAtInput } from './resolve/character-line.js';
export { resolveCharacterLineAt } from './resolve/character-line.js';
export { InMemoryArtifactReader, InMemoryRevisionManifestReader } from './resolve/in-memory.js';

// Player state keyed by player AND game (SC-501 / SC-506 / SC-507)
export type {
  DialogueProgress,
  DialogueProgressInput,
  DialogueProgressRepository,
  Game,
  GameFlagRepository,
  GameRepository,
  GameResolution,
  GameResolutionInput,
  GameVars,
  ResolutionRepository,
  RunConflictCode,
  RunStatus,
  SetFlagResult,
} from './state/ports.js';
export { ActiveRunExistsError, GameNotFoundError, RunConflictError } from './state/ports.js';
export type { RunEnding } from './state/run-endings.js';
export { RUN_ENDING_FLAGS, TIME_LIMIT_ENDING, runEndingFor } from './state/run-endings.js';
export {
  InMemoryDialogueProgressRepository,
  InMemoryGameFlagRepository,
  InMemoryGameRepository,
  InMemoryResolutionRepository,
  InMemoryDiscoveredEndingRepository,
  flagsForGame,
} from './state/in-memory.js';
export type { DiscoveredEnding, DiscoveredEndingRepository } from './state/ports.js';

// Client-owned session pin (SC-504)
export type { SessionStart } from './session/pin.js';
export { NoActiveRevisionError, extractRevisionPin, requirePinnedRevision, startSession } from './session/pin.js';

// World Tick (#165)
export type { Commitment, InboxEvent, Relationship, StoryThread, ThreadState, WorldClock, WorldPorts } from './effects/ports.js';
export { advanceTime, remainingBlocks, sleep, spendTime, DEFAULT_BLOCKS_PER_DAY } from './effects/tick.js';
export { LAST_RUN_DAY, endIfLastDayIsOver, sleepInRun } from './effects/run-clock.js';
export type { TickOptions, TickResult } from './effects/tick.js';
export { interruptingThreads } from './effects/inbox.js';
export { inMemoryWorld } from './effects/in-memory.js';

// Minimal runtime HTTP handlers (SC-510); framework-free, mounted by server/
export type { HandlerRequest, HandlerResponse } from './serve/http.js';
export { createSessionHandler } from './serve/sessions.js';
export {
  createAbandonGameHandler, createActiveGameHandler, createCompleteGameHandler, createGameHandler, createListGamesHandler,
} from './serve/games.js';
export { createLocationScenesHandler, createSceneHandler } from './serve/scenes.js';
export { createDialogueChoiceHandler, createDialogueHandler } from './serve/dialogues.js';
export type { HangoutHandlerDeps, HangoutRelationshipStore, HangoutTxPorts } from './serve/hangout.js';
export { createHangoutOutcomeHandler } from './serve/hangout.js';
export { createEndingsHandler } from './serve/endings.js';

// Event cards, precedence & endings (#166)
export type { LivingContentSource } from './resolve/living-source.js';
export { InMemoryLivingContentSource } from './resolve/living-source.js';
export type { PickEventCardContext } from './resolve/event-card.js';
export { pickEventCard } from './resolve/event-card.js';
export type { Beat, ResolveNextBeatInput } from './resolve/precedence.js';
export { resolveNextBeat } from './resolve/precedence.js';
export { discoverEndings, evaluateEndings } from './resolve/endings.js';

// Runtime telemetry (SC-509) & serving benchmark (SC-508)
export type { LatencySummary, RuntimeTelemetry, RuntimeTelemetryEvent } from './telemetry/metrics.js';
export { InMemoryTelemetrySink, noopTelemetry, summarizeLatencies } from './telemetry/metrics.js';
export type { ServingBenchmarkOptions, ServingBenchmarkResult } from './benchmark/serving-benchmark.js';
export { runServingBenchmark } from './benchmark/serving-benchmark.js';
export { applyRelationshipDeltas } from './effects/relationship-delta.js';
export type { RelationshipDeltaResult } from './effects/relationship-delta.js';
