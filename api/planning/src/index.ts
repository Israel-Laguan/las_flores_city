// api/planning/src/index.ts
// Planning module entry point.
// SC-202, SC-204, SC-205, SC-206: Wire consumers of contracts primitives.

// Re-export from contracts (planning can import contracts)
export type {
  FlagDefinition,
  FlagSemantics,
  ConditionExpr,
  Artifact,
  ArtifactManifest,
  ArtifactId,
  ActiveRevision,
  Revision,
  RevisionId,
  RevisionManifest,
  RevisionReader,
  RevisionWriter,
  FlipInput,
  FlipResult,
  FlipRecord,
} from '@las-flores/api-contracts';

export {
  validateFlagSlug,
  createFlagDefinition,
  isFlagDefinition,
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

// Flag registry (SC-202)
export type {
  CreateFlagInput,
  FlagDefinitionWithMetadata,
  FlagRegistry,
  RetireResult,
} from './canon/flag-registry.js';
export {
  InMemoryFlagRegistry,
  createFlagRegistry,
} from './canon/flag-registry.js';

// Scene def repository (SC-311)
export type {
  ListSceneDefsOptions,
  SceneDefRecord,
  SceneDefRepository,
  UpsertResult,
  UpsertStatus,
} from './canon/scene-def-repository.js';
export {
  InMemorySceneDefRepository,
  SceneDefRetiredError,
  normaliseSceneDef,
  sceneDefContentHash,
} from './canon/scene-def-repository.js';

// Scene overlay repository (SC-314)
export type {
  ListSceneOverlaysOptions,
  SceneOverlayRecord,
  SceneOverlayRepository,
} from './canon/scene-overlay-repository.js';
export {
  InMemorySceneOverlayRepository,
  SceneOverlayRetiredError,
  normaliseSceneOverlay,
  sceneOverlayContentHash,
} from './canon/scene-overlay-repository.js';

// Scene composition (SC-303b)
export type {
  ComposedScene,
  ConditionalLayer,
  Provenance,
  ResolvedScene,
  SceneOverlay,
  SceneOverlayOp,
} from '@las-flores/api-contracts';
export type { ComposeSceneOptions, ComposeSceneResult } from './scene/compose-scene.js';
export { composeScene, sortOverlays } from './scene/compose-scene.js';
// Runtime selection (SC-312) — same engine runtime uses, re-exported for compile-side checks.
export type { PlayerScene } from '@las-flores/api-contracts';
export { resolveSceneForPlayer, selectActiveOverlays } from '@las-flores/api-contracts';

// Weather resolution (SC-305)
export type { ResolvedWeather, WeatherInput, WeatherSource } from './scene/resolve-weather.js';
export { resolveWeather } from './scene/resolve-weather.js';

// Composition golden fixtures (SC-313) — data in api/planning/test-fixtures/scene-composition
export type {
  GoldenCase,
  GoldenCaseExpectation,
  GoldenFixture,
  GoldenPlayerExpectation,
} from './scene/golden-fixtures.js';
export { InvalidGoldenFixtureError, parseGoldenFixture } from './scene/golden-fixtures.js';

// Overlay conflict detection (SC-304)
export type { ConflictReport, SceneConflict, SceneConflictCode } from './scene/conflicts.js';
export {
  conflictsToIssues,
  detectConflicts,
  formatConflictReport,
  stringifyConflictReport,
} from './scene/conflicts.js';

// Personality pools + character line resolution (SC-306/308)
export type {
  CharacterPoolRepository,
  LinkStatus,
  ListPersonalityPoolsOptions,
  PersonalityPoolRecord,
  PersonalityPoolRepository,
} from './canon/personality-pool-repository.js';
export {
  InMemoryCharacterPoolRepository,
  InMemoryPersonalityPoolRepository,
  PersonalityPoolRetiredError,
  PoolLinkError,
  normalisePersonalityPool,
  personalityPoolContentHash,
} from './canon/personality-pool-repository.js';
export type { ResolveCharacterLineInput } from './dialogue/resolve-character-line.js';
export { resolveCharacterLine, resolveSlotLine } from './dialogue/resolve-character-line.js';
export type { DialogueRecord, DialogueRepository, ListDialoguesOptions } from './canon/dialogue-repository.js';
export { DialogueRetiredError, InMemoryDialogueRepository, dialogueDefContentHash } from './canon/dialogue-repository.js';
export type {
  CompileDialogueEntry,
  CompileDialoguesDeps,
  CompileDialoguesOptions,
  CompileDialoguesResult,
} from './compile/compile-dialogues.js';
export { DIALOGUE_COMPILE_ISSUE_CODES, compileDialogues } from './compile/compile-dialogues.js';

// Compile (SC-402/403/405) — scenes + overlays -> content-addressed artifacts + report
export type { ContentLookup, LocationInfo } from './compile/content-lookup.js';
export { InMemoryContentLookup } from './compile/content-lookup.js';
export type { ArtifactRecord, ArtifactStore, PutManyResult } from './compile/artifact-store.js';
export {
  ArtifactIntegrityError,
  InMemoryArtifactStore,
  buildArtifactRecord,
  buildSceneArtifactRecord,
  verifyArtifactRecord,
} from './compile/artifact-store.js';
export type { CompileDeps, CompileScenesOptions, CompileScenesResult } from './compile/compile-scenes.js';
export { compileScenes, sceneReferences } from './compile/compile-scenes.js';
export type { CompilePoolsDeps, CompilePoolsOptions, CompilePoolsResult } from './compile/compile-pools.js';
export { POOL_COMPILE_ISSUE_CODES, compilePools } from './compile/compile-pools.js';
export type { CompileReport, SceneArtifactPayload } from '@las-flores/api-contracts';
export {
  InvalidManifestError,
  RevisionArtifactMissingError,
  manifestHash,
  normaliseManifest,
} from '@las-flores/api-contracts';

// Revisions + publish (SC-404/406)
export type { PublishInput, PublishResult, RevisionRepository } from './compile/revision-repository.js';
export { InMemoryRevisionRepository, manifestFromRecords } from './compile/revision-repository.js';

// Threshold events (SC-206)
export type { ThresholdResult, StatValue, Threshold } from './canon/threshold-events.js';
export {
  ThresholdMonitor,
  applyThresholdCrossing,
  applyThresholdCrossingSimple,
  FixtureFlagState,
} from './canon/threshold-events.js';

// Flag tracking (SC-205)
export type {
  EntityPayload,
  EntityEffects,
  FlagSetEffect,
  FlagUsage,
  FlagEdge,
  FlagRead,
  FlagWrite,
} from './edges/flag-tracking.js';
export {
  SCENE_DEF_ENTITY_TYPE,
  extractFlagUsage,
  extractFlagReadsFromCondition,
  extractFlagSetsFromEffects,
  flagUsageToEdges,
  createFlagEdges,
  validateFlagReferences,
} from './edges/flag-tracking.js';

// Selective Simulation (#166): EventCards, Endings, Seasons
export type {
  EndingRepository,
  EventCardRepository,
  SeasonRepository,
} from './canon/living-repository.js';
export {
  InMemoryEndingRepository,
  InMemoryEventCardRepository,
  InMemorySeasonRepository,
} from './canon/living-repository.js';
export type {
  LivingContentLookup,
  LivingIssue,
  LivingIssueCode,
  LivingValidationInput,
  LivingValidationResult,
} from './validate/validate-living.js';
export { LIVING_ISSUE_CODES, validateLivingContent } from './validate/validate-living.js';
export type {
  CompileLivingDeps,
  CompileLivingIssueCode,
  CompileLivingResult,
  LivingCatalog,
} from './compile/compile-living.js';
export { COMPILE_LIVING_ISSUE_CODES, compileLiving } from './compile/compile-living.js';

// SC-E6 + SC-E10: Scene-shaped intake, delta merge, and narrative consistency checkers
export { applyModifyPatch, applyPlanDeltas, deltaKey } from './plan/merge-delta.js';
export { expandSceneShapedProposal } from './intake/scene-shaped-intake.js';
export type { Tier1IssueCode } from './validate/tier1-shape-checker.js';
export { TIER1_ISSUE_CODES, checkTier1PlanShapes } from './validate/tier1-shape-checker.js';
export type { PlanCanonLookup, Tier2IssueCode } from './validate/tier2-ref-checker.js';
export { TIER2_ISSUE_CODES, checkTier2PlanRefs } from './validate/tier2-ref-checker.js';
export type { KnowledgeProjectionInput } from './edges/knowledge-projection.js';
export { projectKnowsFactEdges } from './edges/knowledge-projection.js';
export type { FactAssertion, MetagameCheckInput, MetagameIssueCode } from './validate/metagame-checker.js';
export { METAGAME_ISSUE_CODES, checkMetagame } from './validate/metagame-checker.js';
export { projectHasItemEdges } from './edges/inventory-projection.js';
export type { InventoryIssueCode } from './validate/inventory-checker.js';
export { INVENTORY_ISSUE_CODES, checkInventoryConsistency } from './validate/inventory-checker.js';
export type { TbCostIssueCode, TimeProseAssistPort } from './validate/tb-cost-checker.js';
export {
  TB_COST_ISSUE_CODES,
  TB_MINUTES,
  checkDialogueTbCost,
  extractProseDurationMinutes,
} from './validate/tb-cost-checker.js';
export type { PlanReviewInput, PlanReviewReport } from './validate/review-plan.js';
export { reviewPlan } from './validate/review-plan.js';

// SC-E7: Entity edges projection, Tier-3 anti-joins, and graph reachability
export {
  projectSceneDefEdges,
  projectDialogueDefEdges,
  projectPlanEntityEdges,
} from './edges/entity-edges-projection.js';
export { projectSceneOverlayEdges } from './edges/overlay-edge-projection.js';
export type { Tier3AntiJoinInput, Tier3IssueCode } from './validate/tier3-anti-join-checker.js';
export { TIER3_ISSUE_CODES, checkTier3AntiJoins } from './validate/tier3-anti-join-checker.js';
export type {
  GraphNodeRef,
  ReachabilityCheckInput,
  ReachabilityIssueCode,
  ReachabilityResult,
} from './validate/reachability-checker.js';
export {
  REACHABILITY_ISSUE_CODES,
  checkGraphReachability,
  computeReachableNodes,
} from './validate/reachability-checker.js';

// Legacy placeholder
export const planningReady = true as const;

// SC-E8: mob pool edges, asset coverage, relationship-delta target checks
export type { CharacterPoolAssignment } from './edges/pool-edge-projection.js';
export { projectMobPoolEdges } from './edges/pool-edge-projection.js';
export type { AssetCoverageIssueCode, CoverageInput, CoverageRequest, CoverageSubject } from './asset/coverage.js';
export { ASSET_COVERAGE_ISSUE_CODES, checkAssetCoverage } from './asset/coverage.js';
export type { RelationshipDeltaIssueCode } from './validate/relationship-delta-checker.js';
export { RELATIONSHIP_DELTA_ISSUE_CODES, checkRelationshipDeltaTargets } from './validate/relationship-delta-checker.js';

// SC-M4: scene-shaped intake handlers (framework-free; mounted by server/).
export type { HandlerRequest, HandlerResponse } from './serve/http.js';
export type { PlanRepository, PlanSummary, StoredPlan, StoredPlanStatus } from './serve/scene-intake.js';
export { createSceneIntakeHandler, getSceneIntakeHandler, listSceneIntakeHandler, parseProposal } from './serve/scene-intake.js';
