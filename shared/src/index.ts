/* eslint-disable max-lines -- single barrel export module for all shared types */
// Re-exports from schema modules (no inline definitions)
export {
  DialogueChoiceSchema,
  DialogueNodeSchema,
  DialogueNodeTypeSchema,
  DialogueNodeVisualSchema,
  RelationshipChangeSchema,
  EffectsSchema,
  NumericComparisonSchema,
  DialogueTreeSchema,
  DialogueOverlaySchema,
  RelationshipAxis,
  RelationshipGateSchema,
} from './schemas/dialogue.js';
export type {
  DialogueChoice,
  DialogueNode,
  DialogueNodeType,
  DialogueNodeVisual,
  RelationshipChange,
  Effects,
  NumericComparison,
  DialogueTree,
  DialogueOverlay,
  RelationshipAxisEnum,
  RelationshipGate,
} from './schemas/dialogue.js';

export {
  RelationshipStatusSchema,
  RelationshipAxesSchema,
  RelationshipDeltaSchema,
  RelationshipSnapshotSchema,
} from './schemas/relationship.js';
export type {
  RelationshipStatus,
  RelationshipAxes,
  RelationshipDelta,
  RelationshipSnapshot,
} from './schemas/relationship.js';

// M48 relationship gates + postures (pure evaluators, server-importable).
export {
  relationshipPassesFilters,
} from './relationshipGates.js';
export type {
  RelationshipConditionState,
  RelationshipStateByTarget,
  RelationshipGatedChoice,
} from './relationshipGates.js';
export {
  derivePosture,
  POSTURE_THRESHOLDS,
  POSTURES,
  PostureSchema,
  isRelationshipDistant,
  computeVibeDecay,
} from './relationshipPostures.js';
export type { Posture } from './relationshipPostures.js';

export { TimeBlockSchema, TimeBlockCostSchema } from './schemas/timeblock.js';
export type { TimeBlock, TimeBlockCost } from './schemas/timeblock.js';

export { UserSchema, UserEntitlementsSchema } from './schemas/user.js';
export type { User, UserEntitlements } from './schemas/user.js';

export { OverlaySchema, OverlayFileSchema } from './schemas/overlay.js';
export type { Overlay, OverlayFile } from './schemas/overlay.js';
export { VaultItemSchema, VaultFileSchema, VaultSignedUrlResponseSchema } from './schemas/vault.js';
export type { VaultItem, VaultFile, VaultSignedUrlResponse } from './schemas/vault.js';

export { LocationSchema } from './schemas/location.js';
export type { Location } from './schemas/location.js';

export {
  PlayerFlagsSchema,
  PlayerStateBagSchema,
  PlayerStatsBagSchema,
  PlayerStateSchema,
  ScenePayloadSchema,
  MoveRequestSchema,
  MoveResponseSchema,
  SleepResponseSchema,
  BankTransactionSchema,
  PlayerEventSchema,
} from './schemas/player.js';
export type {
  PlayerFlags,
  PlayerStateBag,
  PlayerStatsBag,
  PlayerState,
  ScenePayload,
  MoveRequest,
  MoveResponse,
  SleepResponse,
  BankTransaction,
  PlayerEvent,
} from './schemas/player.js';

export {
  ApiResponseSchema,
  ScenePayloadResponseSchema,
  LocationResponseSchema,
  DialogueResponseSchema,
  PlayerStateResponseSchema,
  MoveResponseWrapperSchema,
  SleepResponseWrapperSchema,
  AssetListResponseWrapperSchema,
} from './schemas/api-response.js';
export type {
  ApiResponse,
  ScenePayloadResponse,
  LocationResponse,
  DialogueResponse,
  PlayerStateResponse,
  MoveResponseWrapper,
  SleepResponseWrapper,
  AssetListResponseWrapper,
} from './schemas/api-response.js';

export {
  AssetEntrySchema,
  YAMLCharacterSchema,
  YAMLDialogueSchema,
  YAMLOverlaySchema,
  YAMLMissionSchema,
  YAMLMissionFileSchema,
  YAMLSceneSchema,
  YAMLLocationSchema,
  YAMLDistrictSchema,
} from './schemas/yaml-content.js';
export type {
  AssetEntry,
  YAMLCharacter,
  YAMLDialogue,
  YAMLOverlay,
  YAMLMission,
  YAMLMissionFile,
  YAMLScene,
  YAMLLocation,
} from './schemas/yaml-content.js';

export { MigrationLogSchema } from './schemas/migration.js';
export type { MigrationLog } from './schemas/migration.js';

export {
  LeaderboardBadgeTypeSchema,
  LeaderboardBadgeSchema,
  LeaderboardEntrySchema,
} from './types/leaderboard.js';
export type { LeaderboardBadgeType, LeaderboardBadge, LeaderboardEntry } from './types/leaderboard.js';

export {
  ShopItemSchema,
  ShopItemFileSchema,
  ShopItemTypeSchema,
  ShopCurrencySchema,
  PlayerInventoryItemSchema,
  InventoryAcquisitionSchema,
  ShopPurchaseRequestSchema,
  ShopPurchaseResponseSchema,
  EquipSlotSchema,
  EquipRequestSchema,
  PublicProfileSchema,
  PayPalWebhookEventSchema,
  PayPalResourceSchema,
  PayPalPurchaseUnitSchema,
  PayPalAmountSchema,
  PayPalCaptureStatusSchema,
} from './schemas/shop.js';
export type {
  ShopItem,
  ShopItemFile,
  ShopItemType,
  ShopCurrency,
  PlayerInventoryItem,
  InventoryAcquisition,
  ShopPurchaseRequest,
  ShopPurchaseResponse,
  EquipSlot,
  EquipRequest,
  PublicProfile,
  PayPalWebhookEvent,
  PayPalResource,
  PayPalPurchaseUnit,
  PayPalAmount,
  PayPalCaptureStatus,
} from './schemas/shop.js';

export { AftermathSchema } from './schemas/aftermath.js';
export type { Aftermath } from './schemas/aftermath.js';

export { GigSchema, GigFileSchema } from './schemas/gig.js';
export type { Gig } from './schemas/gig.js';

export { StoryBeatSchema, StoryBeatRegistrySchema } from './schemas/story-beat.js';
export type { StoryBeat, StoryBeatRegistry } from './schemas/story-beat.js';

export { StoryBeatEntrySchema, YAMLStoryArcSchema, YAMLStoryArcFileSchema } from './schemas/story.js';
export type { YAMLStoryArc, YAMLStoryArcFile } from './schemas/story.js';

export { ContentTypeSchema, ContentFileSchema } from './schemas/content-validation.js';
export type { ContentType, ContentFile } from './schemas/content-validation.js';

export { MapTileSchema, MapTileFileSchema } from './schemas/map.js';
export type { MapTile, MapTileFile } from './schemas/map.js';

export { preserveImportantTags } from './importantTags.js';

export { ChunkSchema, FreeLeafSchema, GuardedLeafSchema, LeafSchema, BoundaryReasonSchema } from './schemas/chunk.js';
export type { Chunk, FreeLeaf, GuardedLeaf, Leaf, BoundaryReason } from './schemas/chunk.js';
export { evaluateBoundary } from './schemas/chunk.js';

// Choice condition evaluator (single source of truth for flag/state/stat gating).
export {
  choicePassesFilters,
  metadataConditionsPass,
  parseNumericComparison,
  compareNumber,
  RELATIONSHIP_STAT_PREFIXES,
} from './conditions.js';
export type {
  PlayerConditionState,
  ConditionedChoice,
  ParsedComparison,
} from './conditions.js';

export {
  AssetBaseSchema,
  AssetVariantSchema,
  GenerateBasesRequestSchema,
  GenerateVariantsRequestSchema,
  ApproveBaseRequestSchema,
  AssetListResponseSchema,
  PromptCatalogEntrySchema,
  PromptCatalogResponseSchema,
  PublishAssetRequestSchema,
  PublishAssetResponseSchema,
  AssetGroupSummarySchema,
  AssetListAllResponseSchema,
} from './schemas/assets.js';
export type {
  AssetBase,
  AssetVariant,
  GenerateBasesRequest,
  GenerateVariantsRequest,
  ApproveBaseRequest,
  AssetListResponse,
  PromptCatalogEntry,
  PromptCatalogResponse,
  PublishAssetRequest,
  PublishAssetResponse,
  AssetGroupSummary,
  AssetListAllResponse,
} from './schemas/assets.js';

export {
  AssetNeedSchema,
  ContentPlanItemSchema,
  ContentLinkSchema,
  ContentPlanSchema,
  FeedbackLogEntrySchema,
  IntakeConflictPreviewSchema,
  HarnessFindingSchema,
  HarnessReportSchema,
} from './schemas/story-builder.js';
export type {
  AssetNeed,
  ContentPlanItem,
  ContentLink,
  ContentPlan,
  FeedbackLogEntry,
  IntakeConflictPreview,
  HarnessFinding,
  HarnessReport,
} from './schemas/story-builder.js';

export {
  CheckResultSchema,
  VerificationReportSchema,
} from './schemas/verification.js';
export type {
  CheckResult,
  VerificationReport,
} from './schemas/verification.js';

export {
  EntityAliasSchema,
  ResolutionAlternativeSchema,
  IdentityResolutionSchema,
  CheckedScopeSchema,
  BoundedConflictSchema,
  ConflictReportSchema,
} from './schemas/entity-identity.js';
export type {
  EntityAlias,
  ResolutionAlternative,
  IdentityResolution,
  CheckedScope,
  BoundedConflict,
  ConflictReport,
} from './schemas/entity-identity.js';

export { JobRunSchema, JobTypeSchema, JobStatusSchema } from './schemas/job-run.js';

export {
  CritiqueAnnotationSchema,
  CritiqueEvidenceSchema,
  CritiqueRelatedEntitySchema,
  CritiqueAnnotationsResultSchema,
  CritiqueScopeSchema,
  CritiqueStatusSchema,
  CritiqueAnnotationDraftSchema,
} from './schemas/critique-annotation.js';
export type {
  CritiqueAnnotation,
  CritiqueEvidence,
  CritiqueRelatedEntity,
  CritiqueAnnotationsResult,
  CritiqueScope,
  CritiqueStatus,
  CritiqueAnnotationDraft,
} from './schemas/critique-annotation.js';

export {
  ChatMessageSchema,
  ChatModeSchema,
  ConflictChatContextSchema,
  ReviewQueueItemSchema,
} from './schemas/chat.js';
export type {
  ChatMessage,
  ChatMode,
  ConflictChatContext,
  ReviewQueueItem,
} from './schemas/chat.js';

export {
  GraphNodeTypeSchema,
  GraphDeltaOpSchema,
  GraphDeltaSchema,
  GraphContentNodeSchema,
  GraphEdgeSchema,
  GraphMergedViewSchema,
  GraphImpactAnalysisSchema,
  GraphDeltaEdgeSchema,
  NODE_TYPE_TO_CONTENT_TYPE,
  CONTENT_TYPE_TO_NODE_TYPE,
  EDGE_FIELD_MAPPINGS,
  UNSUPPORTED_EDGE_TYPES,
  findEdgeMapping,
  ResolutionStatusSchema,
  ResolutionCandidateSchema,
  ResolutionBlockSchema,
  IntakeDiagnosticKindSchema,
  IntakeDiagnosticSchema,
  IntakeNoteSchema,
  ConsistencySeveritySchema,
  ConsistencyFindingSchema,
  ConsistencyReportSchema,
} from './schemas/graph-delta.js';
export type {
  GraphNodeType,
  GraphDeltaOp,
  GraphDelta,
  GraphContentNode,
  GraphEdge,
  GraphMergedView,
  GraphMergedRevision,
  GraphImpactAnalysis,
  GraphDeltaEdge,
  EdgeFieldMapping,
  ResolutionStatus,
  ResolutionCandidate,
  ResolutionBlock,
  IntakeDiagnosticKind,
  IntakeDiagnostic,
  IntakeNote,
  ConsistencySeverity,
  ConsistencyFinding,
  ConsistencyReport,
} from './schemas/graph-delta.js';


export type { JobRun, JobType, JobStatus } from './schemas/job-run.js';

export {
  PatchSchema,
  PatchCreateSchema,
  PatchStatusSchema,
  PatchOpSchema,
  CanonRevisionSchema,
  RollbackResultSchema,
} from './schemas/revision.js';
export type {
  Patch,
  PatchCreate,
  PatchStatus,
  PatchOp,
  CanonRevision,
  RollbackResult,
} from './schemas/revision.js';

export {
  ClaimSchema,
  ClaimCreateSchema,
  ClaimStatusSchema,
  EvidenceSchema,
  EvidenceCreateSchema,
  ClaimTransitionSchema,
  ClaimTransitionRequestSchema,
  ClaimDetailSchema,
} from './schemas/claim.js';
export type {
  Claim,
  ClaimCreate,
  ClaimStatus,
  Evidence,
  EvidenceCreate,
  ClaimTransition,
  ClaimTransitionRequest,
  ClaimDetail,
} from './schemas/claim.js';

export { isUuid } from './schemas/uuid.js';
export { uuidv4 } from './utils/uuid.js';
