// api/contracts/src/index.ts
// SC-102: Re-exports all submodules for the contracts module.
// contracts/ is a leaf module - it may be imported by both planning/ and runtime/,
// but may NOT import either of them.

// Flags
export type { FlagDefinition, FlagSemantics, FlagState } from './flags/flag-definition.js';
export {
  FLAG_SLUG_PATTERN,
  MAX_SLUG_LENGTH,
  InvalidFlagSlugError,
  validateFlagSlug,
  createFlagDefinition,
  isFlagDefinition,
} from './flags/flag-definition.js';
export {
  CANON_FLAG_PREFIX,
  canonCommittedFlag,
  canonFlagHeroine,
  isReservedFlagSlug,
  validateWritableFlagSlug,
} from './flags/canon-flag.js';

// Weather
export type { WeatherTag } from './weather/index.js';
export {
  WEATHER_TAGS,
  DEFAULT_WEATHER_TAG,
  TIME_OF_DAY_VARIANT_TAGS,
  InvalidWeatherTagError,
  isWeatherTag,
  validateWeatherTag,
} from './weather/index.js';

// Condition
export type {
  ConditionExpr,
  FlagCondition,
  NotCondition,
  AndCondition,
  OrCondition,
  TrueCondition,
  FalseCondition,
  FlagSet,
} from './condition/index.js';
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
} from './condition/index.js';
export type { CoSatisfiableResult, CoSatisfiableOptions } from './condition/index.js';
export { MAX_SAT_VARS, coSatisfiable } from './condition/index.js';

// Scene (SC-301)
export type { SceneDef, SceneDefInput, SceneTime, RoleSlot, SlotPosition, ValidateSceneOptions } from './scene/index.js';
export {
  SCENE_SCHEMA_VERSION,
  SCENE_TIMES,
  InvalidSceneDefError,
  createSceneDef,
  isSceneTime,
  sceneDefToJSON,
  sceneDefFromJSON,
  stringifySceneDef,
  isValidSlug,
  isUuid,
  SLOT_POSITIONS,
  isSlotPosition,
  findDuplicateSlotIds,
  SCENE_ISSUE_CODES,
  validateScene,
} from './scene/index.js';
export type { SceneIssueCode, SceneIssue, SceneValidationResult } from './scene/index.js';

// Scene overlays (SC-303a)
export type {
  SceneOverlay,
  SceneOverlayInput,
  SceneOverlayOp,
  AddDialogueRefsOp,
  AddItemsOp,
  AddRoleSlotOp,
  AddSlotLinesOp,
  CastSlotOp,
  SetWeatherOp,
  SetTimeOp,
  SceneOverlayOpName,
  SceneOverlayOpKind,
  ValidateSceneOverlayOptions,
  SceneOverlayIssueCode,
  SceneOverlayIssue,
  SceneOverlayValidationResult,
} from './scene/index.js';
export {
  InvalidSceneOverlayError,
  createSceneOverlay,
  sceneOverlayOpToJSON,
  sceneOverlayToJSON,
  sceneOverlayFromJSON,
  stringifySceneOverlay,
  SCENE_OVERLAY_SCHEMA_VERSION,
  SCENE_OVERLAY_OPS,
  SCENE_OVERLAY_OP_NAMES,
  isSceneOverlayOpName,
  SCENE_OVERLAY_ISSUE_CODES,
  validateSceneOverlay,
} from './scene/index.js';

// Scene composition engine (SC-303b, shared by planning compile + runtime)
export type {
  ApplyResult,
  ComposedScene,
  ConditionalLayer,
  OverlayLayer,
  Provenance,
  ProvenanceSource,
  ResolvedScene,
  SceneComposeIssue,
  SceneComposeIssueCode,
} from './scene/index.js';
export { SCENE_COMPOSE_ISSUE_CODES, applyOverlayOps, toComposedScene } from './scene/index.js';
export type { PlayerScene } from './scene/index.js';
export { resolveSceneForPlayer, selectActiveOverlays } from './scene/index.js';

// Scene lines (SC-307; also the SC-306 pool line shape)
export type { LineWhen, SlotLine, LineProblem } from './scene/index.js';
export {
  LINE_WHEN_KEYS,
  SLOT_LINE_JSON_KEYS,
  checkLineWhen,
  checkSlotLine,
  lineWhenSpecificity,
  lineWhenToJSON,
  slotLineKey,
  slotLineToJSON,
} from './scene/index.js';

// Personality pools + the specificity ladder (SC-306/308)
export type { PoolLine } from './scene/line.js';
export {
  POOL_LINE_JSON_KEYS,
  checkPoolLine,
  poolLineFromJSON,
  poolLineToJSON,
} from './scene/line.js';
export type {
  PersonalityPool,
  PersonalityPoolInput,
  PoolIssue,
  PoolIssueCode,
  PoolValidationResult,
} from './dialogue/personality-pool.js';
export {
  InvalidPersonalityPoolError,
  PERSONALITY_POOL_JSON_KEYS,
  PERSONALITY_POOL_SCHEMA_VERSION,
  POOL_ISSUE_CODES,
  createPersonalityPool,
  personalityPoolFromJSON,
  personalityPoolToJSON,
  stringifyPersonalityPool,
  validatePersonalityPool,
} from './dialogue/personality-pool.js';
export type { LineCandidate, LineContext, LineRung } from './dialogue/resolve-line.js';
export {
  LINE_RUNGS,
  lineApplies,
  poolLineCandidates,
  resolveLine,
  slotLineCandidates,
} from './dialogue/resolve-line.js';
export type {
  DialogueChoiceDef,
  DialogueDef,
  DialogueEffects,
  DialogueVisual,
  RelationshipSet,
  DialogueIssueCode,
  DialogueNodeDef,
  DialogueNodeType,
} from './dialogue/dialogue-def.js';
export {
  DIALOGUE_ISSUE_CODES,
  DIALOGUE_NODE_TYPES,
  DIALOGUE_SCHEMA_VERSION,
  InvalidDialogueDefError,
  dialogueDefFromJSON,
  dialogueDefToJSON,
  extractDialogueCharacterRefs,
  extractDialogueFlagRefs,
  extractDialogueFlags,
  validateDialogueDef,
} from './dialogue/dialogue-def.js';
export type { DialogueGate, DialogueGateContext, Gated } from './dialogue/dialogue-gate.js';
export { EMPTY_GATE_CONTEXT, isOpen } from './dialogue/dialogue-gate.js';

// Validation (shared issue format)
export type { IssueSeverity, ValidationIssue, ValidationResult } from './validation/index.js';
export { ISSUE_SEVERITIES, createValidationResult, issuePath } from './validation/index.js';

// Artifact
export type {
  Artifact,
  ArtifactId,
  ArtifactManifest,
  ArtifactValidation,
  ContentHash,
  ArtifactType,
  ISODateString,
  ManifestVersion,
} from './artifact/artifact.js';
export {
  ARTIFACT_TYPES,
  ARTIFACT_ID_PATTERN,
  CONTENT_HASH_PATTERN,
  validateContentHash,
  createArtifactId,
  isArtifactId,
  isArtifact,
  isArtifactManifest,
} from './artifact/artifact.js';

// Scene artifact + compile report (SC-401/402/405)
export type {
  CompileIssue,
  CompileIssueCode,
  CompileReport,
  CompileSceneEntry,
  CompileSceneStatus,
  SceneArtifactPayload,
  CharacterPoolsArtifactPayload,
  DialogueArtifactPayload,
  ArtifactReader,
  StoredArtifact,
} from './artifact/index.js';
export {
  COMPILE_ISSUE_CODES,
  COMPILE_REPORT_VERSION,
  SCENE_ARTIFACT_SCHEMA_VERSION,
  CHARACTER_POOLS_ARTIFACT_SCHEMA_VERSION,
  DIALOGUE_ARTIFACT_SCHEMA_VERSION,
  InvalidPoolArtifactError,
  InvalidSceneArtifactError,
  InvalidDialogueArtifactError,
  characterPoolsArtifactContentHash,
  characterPoolsArtifactFromBytes,
  characterPoolsArtifactToJSON,
  personalityPoolArtifactContentHash,
  personalityPoolArtifactFromBytes,
  stringifyCharacterPoolsArtifact,
  stringifyPersonalityPoolArtifact,
  dialogueArtifactContentHash,
  dialogueArtifactFromBytes,
  dialogueArtifactPayloadFromJSON,
  dialogueArtifactPayloadToJSON,
  stringifyDialogueArtifact,
  buildCompileReport,
  sceneArtifactContentHash,
  sceneArtifactPayloadFromJSON,
  sceneArtifactPayloadToJSON,
  sha256Hex,
  stringifyCompileReport,
  stringifySceneArtifact,
} from './artifact/index.js';

// Revision (SC-404, D1: bundle revision + compare-and-swap pointer)
export type {
  ActiveRevision,
  CreateRevisionInput,
  FlipFailureCode,
  FlipInput,
  FlipRecord,
  FlipResult,
  ManifestEntry,
  Revision,
  RevisionId,
  RevisionManifest,
  RevisionReader,
  RevisionWriter,
} from './revision/index.js';
export {
  InvalidManifestError,
  RevisionArtifactMissingError,
  isRevisionId,
  manifestHash,
  normaliseManifest,
} from './revision/index.js';

// Selective Simulation (#166 + #167): RelationshipGate, EventCard, Ending, Season, HangoutOutcomeIntent
export type {
  AxisBound,
  GateIssue,
  GateIssueCode,
  GateTimeOfDay,
  GateValidationResult,
  RelationshipAxis,
  RelationshipGate,
  RelationshipMeter,
  RelationshipSnapshot,
} from './gate/relationship-gate.js';
export {
  GATE_ISSUE_CODES,
  GATE_JSON_KEYS,
  GATE_TIME_OF_DAY,
  InvalidRelationshipGateError,
  RELATIONSHIP_AXES,
  RELATIONSHIP_AXIS_RANGES,
  RELATIONSHIP_METERS,
  RELATIONSHIP_METER_RANGES,
  checkRelationshipGate,
  evaluateRelationshipGate,
  relationshipGateFromJSON,
  relationshipGateToJSON,
  validateRelationshipGate,
} from './gate/relationship-gate.js';
export { derivePosture } from './gate/posture.js';
export type {
  EventCard,
  EventCardCategory,
  EventCardIssue,
  EventCardIssueCode,
  EventCardValidationResult,
} from './event-card/event-card.js';
export {
  EVENT_CARD_CATEGORIES,
  EVENT_CARD_ISSUE_CODES,
  EVENT_CARD_JSON_KEYS,
  EVENT_CARD_REQUIRED_KEYS,
  EVENT_CARD_SCHEMA_VERSION,
  InvalidEventCardError,
  eventCardFromJSON,
  eventCardToJSON,
  validateEventCard,
} from './event-card/event-card.js';
export type {
  Ending,
  EndingIssue,
  EndingIssueCode,
  EndingKind,
  EndingValidationResult,
} from './ending/ending.js';
export {
  ENDING_ISSUE_CODES,
  ENDING_JSON_KEYS,
  ENDING_KINDS,
  ENDING_REQUIRED_KEYS,
  ENDING_SCHEMA_VERSION,
  InvalidEndingError,
  endingFromJSON,
  endingToJSON,
  validateEnding,
} from './ending/ending.js';
export type {
  Season,
  SeasonIssue,
  SeasonIssueCode,
  SeasonValidationResult,
} from './season/season.js';
export {
  DEFAULT_SEASON_LENGTH_DAYS,
  InvalidSeasonError,
  SEASON_ISSUE_CODES,
  SEASON_JSON_KEYS,
  SEASON_SCHEMA_VERSION,
  seasonFromJSON,
  seasonToJSON,
  validateSeason,
} from './season/season.js';
export type {
  HangoutIntentIssue,
  HangoutIntentIssueCode,
  HangoutOutcomeIntent,
  HangoutVibe,
  ParseHangoutIntentResult,
} from './hangout/hangout-intent.js';
export {
  HANGOUT_INTENT_ISSUE_CODES,
  HANGOUT_INTENT_JSON_KEYS,
  HANGOUT_LIMITS,
  HANGOUT_VIBES,
  clampHangoutFamiliarityDelta,
  parseHangoutIntent,
} from './hangout/hangout-intent.js';

// Legacy placeholder (for backwards compatibility)
export const contractsReady = true as const;

// #172 RFC: Dialogue Caching & Character Casting
export type {
  AxisTier,
  DialogueVariantContextualInput,
  DialogueVariantKeyInput,
  VariantCharacterTier,
} from './rfc/dialogue-variant-key.js';
export {
  AXIS_TIER_COUNT,
  CastAwareVariantError,
  buildDialogueVariantKey,
  quantizeAxisTier,
} from './rfc/dialogue-variant-key.js';
export type {
  CastAssignment,
  CastingIssue,
  CastingIssueCode,
  CastingValidationResult,
  CharacterTier,
  StoryTemplateSlot,
} from './rfc/character-casting.js';
export {
  CASTING_ISSUE_CODES,
  CHARACTER_TIERS,
  castIdempotencyKey,
  isCastStale,
  validateCastAssignment,
  validateStoryTemplateSlot,
} from './rfc/character-casting.js';

// Plan deltas (SC-601 / SC-602)
export type {
  PlanDelta,
  PlanDeltaIssueCode,
  PlanDeltaOp,
  PlanEntityType,
  SceneShapedProposal,
} from './plan/plan-delta.js';
export {
  PLAN_DELTA_ISSUE_CODES,
  PLAN_DELTA_OPS,
  PLAN_ENTITY_TYPES,
  validatePlanDeltaShape,
} from './plan/plan-delta.js';

// Knowledge ledger (SC-1001)
export type {
  AcquiredVia,
  CharacterKnowsFact,
  FactDef,
  FactExposure,
  FactIssueCode,
  KnowsFactEdgeRow,
} from './knowledge/knowledge-ledger.js';
export {
  ACQUIRED_VIA_VALUES,
  FACT_ISSUE_CODES,
  PLAYER_CHARACTER_ID,
  validateFactDef,
} from './knowledge/knowledge-ledger.js';

// Inventory possession ledger (SC-1004)
export type {
  HasItemEdgeRow,
  ItemEvent,
  ItemEventIssueCode,
  ItemEventOp,
  ItemPossessionState,
} from './inventory/inventory-ledger.js';
export {
  ITEM_EVENT_ISSUE_CODES,
  ITEM_EVENT_OPS,
  ITEM_POSSESSION_STATES,
  validateItemEvent,
} from './inventory/inventory-ledger.js';

// Entity edges (SC-E7)
export type { AliasHint, EntityEdgeKind, EntityEdgeRow, EntityType } from './edges/entity-edge.js';
export {
  ENTITY_EDGE_KINDS,
  ENTITY_TYPES,
  entityEdgeKey,
  isKnownEdgeKind,
  isKnownEntityType,
  isValidEntityEdgeRow,
} from './edges/entity-edge.js';

// Activity, look/asset model, mob pools (SC-E8)
export type { ActivityDef, ActivityIssueCode, ActivityVerb } from './activity/activity-def.js';
export { ACTIVITY_ISSUE_CODES, ACTIVITY_VERBS, validateActivityCatalog, validateActivityDef } from './activity/activity-def.js';
export type { ContentTier, Look, LookIssueCode, LookOwnerKind, LookVariant } from './asset/look.js';
export {
  BASE_LOOK,
  BASE_VARIANT,
  CONTENT_TIERS,
  LOOK_ISSUE_CODES,
  LOOK_OWNER_KINDS,
  lookVariantKey,
  validateLook,
} from './asset/look.js';
export type { MobPool, MobPoolIssueCode } from './asset/mob-pool.js';
export { MOB_POOL_ISSUE_CODES, validateMobPool } from './asset/mob-pool.js';
export type { FallbackResolution, FallbackStep, LookRequest } from './asset/fallback.js';
export { fallbackChain, resolveLookVariant } from './asset/fallback.js';
