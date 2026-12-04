// @las-flores/db — the only package that talks to Postgres on behalf of api/*.
// Pools are the existing infra ones (AGENTS.md: no new pools / cache layers); they are re-exported, not duplicated.
export { oltpPool, withOLTPTransaction, contentPool, queryContent, queryOLAP } from '@las-flores/infra';
export type { QueryFn } from './queryFn.js';

export { PgArtifactStore } from './planning/PgArtifactStore.js';
export { PgContentLookup } from './planning/PgContentLookup.js';
export { PgEntityEdgesRepository } from './planning/PgEntityEdgesRepository.js';
export type {
  AliasTargetType,
  DanglingTargetRow,
  FlagAntiJoinRow,
  ReachableNodeRow,
  TxRunner,
} from './planning/PgEntityEdgesRepository.js';
export { PgFlagRegistry } from './planning/PgFlagRegistry.js';
export { PgPlanCanonLookup } from './planning/PgPlanCanonLookup.js';
export { PgPlanRepository } from './planning/PgPlanRepository.js';
export { PgPersonalityPoolRepository, PgCharacterPoolRepository } from './planning/PgPersonalityPoolRepository.js';
export { PgRevisionRepository } from './planning/PgRevisionRepository.js';
export { PgSceneDefRepository } from './planning/PgSceneDefRepository.js';
export { PgSceneOverlayRepository } from './planning/PgSceneOverlayRepository.js';

export { PgArtifactReader } from './runtime/PgArtifactReader.js';
export {
  PgDialogueProgressRepository,
  PgGameFlagRepository,
  PgGameRepository,
  PgResolutionRepository,
} from './runtime/PgGameStateRepositories.js';
export { PgPlayerIdentityBridge, type PlayerIdentityResolver } from './runtime/PgPlayerIdentityBridge.js';
export { PgRevisionReader } from './runtime/PgRevisionReader.js';
export * from './runtime/PgSimulationRepositories.js';
export { pgWorldPorts, withPgWorldPorts } from './runtime/PgWorldStateAdapter.js';

export { runMigrations, type MigrationTarget } from './migrate.js';
export { importContent, loadContent, type ImportResult } from './importer/importContent.js';
