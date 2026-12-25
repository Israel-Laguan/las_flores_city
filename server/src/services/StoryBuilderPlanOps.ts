import path from 'node:path';
import fs from 'node:fs/promises';
import type { ContentPlan, ContentPlanItem, AssetNeed, GraphDelta } from '@las-flores/shared';
import { fileContentId, generateYaml, resolveFilePath } from './ContentSkeletonGenerator.js';
import { validateContent } from '../content/validate.js';
import { migrateContent, type MigrateContentOptions } from '../content/migrate.js';
import {
  writePlanItems,
  rollbackFiles,
  collectAssetTasks,
  topologicalSort,
  applyLink,
  isWrittenByPlan,
} from './StoryBuilderFileWriter.js';
import { buildValidationErrors } from './StoryBuilderValidation.js';
import { resolveContentDir, generateLoreStubs } from './StoryBuilderLore.js';
import { generatePromptFiles } from './PromptFileGenerator.js';
import { applyDelta, preflightDeltas } from './GraphDeltaService.js';
import { isNeo4jEnabled, runNeo4jTransaction } from './Neo4jClient.js';
import { uuidv4, CONTENT_TYPE_TO_NODE_TYPE } from '@las-flores/shared';

export interface ExecutionResult {
  success: boolean;
  createdFiles: string[];
  updatedFiles: string[];
  validationErrors: string[];
  warnings: string[];
  migrationResult: any;
  assetTasks: Array<{ item: ContentPlanItem; needs: AssetNeed[] }>;
  error?: string;
}

export interface PreviewResult {
  items: Array<{
    name: string;
    type: string;
    action: string;
    filePath: string;
    yamlPreview: string;
    existingYaml?: string;
    isNew: boolean;
  }>;
  links: Array<{
    fromItem: string;
    toItem: string;
    field: string;
    action: string;
  }>;
}

export interface StagingResult {
  success: boolean;
  createdFiles: string[];
  updatedFiles: string[];
  validationErrors: string[];
  warnings: string[];
  loreFiles?: string[];
  promptFiles?: string[];
  itemResults?: Array<{
    itemId: string;
    name: string;
    status: 'success' | 'failed' | 'skipped';
    error?: string;
    filePath?: string;
  }>;
  error?: string;
}

export async function executePlan(plan: ContentPlan, options?: MigrateContentOptions): Promise<ExecutionResult> {
  const createdFiles: string[] = [];
  const updatedFiles: string[] = [];
  const fileSnapshots = new Map<string, string | null>(); // fullPath -> original content (null for created)
  const contentDir = resolveContentDir();

  try {
    const { sorted: sortedItems, missingDeps } = topologicalSort(plan.items);

    const itemResults = await writePlanItems(sortedItems, contentDir, createdFiles, updatedFiles, fileSnapshots, plan.id);

    // If any items failed, roll back and report
    const failedItems = itemResults.filter(r => r.status === 'failed');
    if (failedItems.length > 0) {
      await rollbackFiles(fileSnapshots);
      return {
        success: false,
        createdFiles,
        updatedFiles,
        validationErrors: [],
        warnings: [],
        migrationResult: null,
        assetTasks: [],
        error: failedItems.map(r => `${r.name}: ${r.error}`).join('; '),
      };
    }

    for (const link of plan.links) {
      await applyLink(link, plan.items, contentDir, fileSnapshots, plan.id);
    }

    const validationResult = await validateContent(contentDir);
    const depErrors = missingDeps.map(d =>
      `Item "${d.itemName}" (${d.itemId}) references missing dependency: ${d.missingDepId}`
    );

    if (!validationResult.valid) {
      await rollbackFiles(fileSnapshots);
      return {
        success: false,
        createdFiles,
        updatedFiles,
        validationErrors: buildValidationErrors(validationResult.errors, depErrors),
        warnings: depErrors,
        migrationResult: null,
        assetTasks: [],
      };
    }

    // Include missing dep warnings in success path (non-blocking)
    if (depErrors.length > 0) {
      console.warn('[story-builder] Missing dependencies:', depErrors);
    }

    const migrationResult = await migrateContent(contentDir, undefined, options);
    if (!migrationResult.success) {
      return {
        success: false,
        createdFiles,
        updatedFiles,
        validationErrors: migrationResult.errors,
        warnings: depErrors,
        migrationResult,
        assetTasks: [],
        error: migrationResult.errors[0] ?? 'Migration failed',
      };
    }
    const assetTasks = collectAssetTasks(plan.items);

    return {
      success: true,
      createdFiles,
      updatedFiles,
      validationErrors: [],
      warnings: depErrors,
      migrationResult,
      assetTasks,
    };
  } catch (error: any) {
    await rollbackFiles(fileSnapshots);
    return {
      success: false,
      createdFiles,
      updatedFiles,
      validationErrors: [],
      warnings: [],
      migrationResult: null,
      assetTasks: [],
      error: error.message,
    };
  }
}

export async function previewPlan(plan: ContentPlan): Promise<PreviewResult> {
  const contentDir = resolveContentDir();
  const { sorted: items } = topologicalSort(plan.items);

  const previewItems: PreviewResult['items'] = [];

  for (const item of items) {
    const yamlStr = generateYaml(item);
    const filePath = resolveFilePath(item);
    const fullPath = path.join(contentDir, filePath);

    let existingYaml: string | undefined;
    let isNew = true;

    try {
      await fs.access(fullPath);
      existingYaml = await fs.readFile(fullPath, 'utf-8');
      isNew = false;
    } catch (err: any) {
      if (err.code === 'ENOENT') {
        // File doesn't exist — new file
      } else {
        throw new Error(`Cannot read existing file ${filePath}: ${err.message}`);
      }
    }

    previewItems.push({
      name: item.name,
      type: item.type,
      action: item.action,
      filePath,
      yamlPreview: yamlStr,
      existingYaml,
      isNew,
    });
  }

  return {
    items: previewItems,
    links: plan.links,
  };
}

/**
 * Returns a list of human-readable conflict errors for any `create` item whose
 * target file already exists on disk. `create` must never overwrite a file,
 * except one this same plan wrote earlier (M54: interrupted or retried staging).
 */
export async function checkCreateConflicts(plan: ContentPlan, contentDir: string, planId: string = plan.id): Promise<string[]> {
  const errors: string[] = [];
  for (const item of plan.items) {
    if (item.action !== 'create') continue;
    const filePath = resolveFilePath(item);
    const fullPath = path.join(contentDir, filePath);
    try {
      await fs.access(fullPath);
      if (await isWrittenByPlan(fullPath, planId, fileContentId(item))) continue;
      errors.push(`Item "${item.name}" (${item.type}:${item.slug}) targets existing file: ${filePath}`);
    } catch (err: any) {
      if (err.code !== 'ENOENT') {
        errors.push(`Cannot stat target for "${item.name}" (${item.type}:${item.slug}): ${err.message}`);
      }
    }
  }
  return errors;
}

/**
 * Create a MODIFY GraphDelta for an existing entity with changed fields.
 * Used by lore generation to emit deltas to the graph.
 *
 * The `fields` on a MODIFY delta must be the FULL post-approve field set
 * (a shadow copy of the canon node), not just the changed fields — otherwise
 * the materialize pipeline would erase unchanged fields (including name)
 * when applying the delta. We merge the changed fields onto the item's
 * existing fields to produce the complete set.
 */
function createModifyDelta(
  planId: string,
  item: ContentPlanItem,
  nodeId: string,
  changedFields: Record<string, any>,
): GraphDelta | null {
  const mergedFields: Record<string, any> = { ...(item.fields || {}) };
  for (const [key, value] of Object.entries(changedFields)) {
    if (!key.includes('.')) { mergedFields[key] = value; continue; }
    const parts = key.split('.');
    let target = mergedFields;
    for (const part of parts.slice(0, -1)) target = (target[part] && typeof target[part] === 'object') ? target[part] : (target[part] = {});
    target[parts[parts.length - 1]] = value;
  }
  // Only content types that map to a graph node type can be modified in the
  // graph. ContentTypeSchema includes types (gig, vault, story, shop_item,
  // map_tile, story_beat) with no corresponding GraphNodeType; emitting a
  // MODIFY delta for those would fail GraphDeltaSchema.parse downstream.
  // Guard here and return null so the caller can skip silently-but-explicitly.
  const nodeType = CONTENT_TYPE_TO_NODE_TYPE[item.type];
  if (!nodeType) {
    console.warn(
      `[story-builder] Skipping MODIFY delta for ${item.name}: no graph node type mapped for content type '${item.type}'`,
    );
    return null;
  }
  return {
    id: uuidv4(),
    planId,
    nodeType: nodeType as GraphDelta['nodeType'],
    nodeId,
    op: 'MODIFY',
    // Merge changed fields onto the item's complete field set so unchanged
    // fields (name, description, etc.) are preserved in the shadow node.
    fields: mergedFields,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Emit a MODIFY delta for lore content to Neo4j.
 * Lore is stored in fields like lore_path, narrative_path, or as a lore_content field.
 */
export async function emitLoreDelta(
  planId: string,
  item: ContentPlanItem,
  loreContent: string,
  fieldName: string = 'lore_content',
): Promise<void> {
  if (!isNeo4jEnabled() || !planId) return;

  // New (ADD) items have no canonical node yet — skip delta emission.
  if (!item.entity_id) return;

  // Resolve the stable canonical node identity from entity_id, falling back
  // to fields.id (a persisted entity UUID) before the transient item.id.
  const nodeId = item.entity_id ?? (item.fields as any)?.id;
  if (!nodeId) return;

  const delta = createModifyDelta(planId, item, nodeId, { [fieldName]: loreContent });
  if (!delta) return;

  try {
    await runNeo4jTransaction(async (tx) => {
      await preflightDeltas([delta], tx);
      await applyDelta(delta, tx);
    });
  } catch (err: any) {
    throw new Error(`Failed to emit MODIFY delta for lore on ${item.name} (${item.type}:${nodeId}): ${err.message}`, { cause: err });
  }
}

/**
 * Write and validate a plan's files. `planId` is stamped into the YAML: pass the
 * planning.plans row id whenever there is a row (`plan.id` is client-editable).
 */
export async function stagePlan(plan: ContentPlan, planId: string = plan.id): Promise<StagingResult> {
  const createdFiles: string[] = [];
  const updatedFiles: string[] = [];
  const fileSnapshots = new Map<string, string | null>();
  const contentDir = resolveContentDir();
  const isScaffolded = !!plan._meta?.scaffolded_at;
  // Template replays (scoped template plans) are allowed to overwrite their own
  // target files in place, so the create-conflict gate does not apply to them.
  // Conflict detection for non-template plans is unchanged.
  const isTemplateReplay = !!plan._meta?.template_replay;

  try {
    if (!isScaffolded && !isTemplateReplay) {
      const conflicts = await checkCreateConflicts(plan, contentDir, planId);
      if (conflicts.length > 0) {
        return {
          success: false,
          createdFiles,
          updatedFiles,
          validationErrors: conflicts,
          warnings: [],
          itemResults: [],
          error: `Refusing to stage: ${conflicts.length} 'create' item(s) target an existing file`,
        };
      }
    }

    const { sorted: sortedItems } = topologicalSort(plan.items);

    let itemResults: Array<{ itemId: string; name: string; status: 'success' | 'failed' | 'skipped'; error?: string; filePath?: string }> = [];

    if (!isScaffolded) {
      const writeResults = await writePlanItems(sortedItems, contentDir, createdFiles, updatedFiles, fileSnapshots, planId);
      itemResults = writeResults;

      const failedItems = itemResults.filter(r => r.status === 'failed');
      if (failedItems.length > 0) {
        await rollbackFiles(fileSnapshots);
        return {
          success: false,
          createdFiles,
          updatedFiles,
          validationErrors: [],
          warnings: [],
          itemResults,
          error: `${failedItems.length} item(s) failed`,
        };
      }
    } else {
      itemResults = sortedItems.map(item => ({
        itemId: item.id,
        name: item.name,
        status: 'skipped' as const,
        filePath: undefined,
      }));
    }

    for (const link of plan.links) {
      await applyLink(link, plan.items, contentDir, fileSnapshots, planId);
    }

    const validationResult = await validateContent(contentDir);

    if (!validationResult.valid) {
      if (!isScaffolded) {
        await rollbackFiles(fileSnapshots);
      }
      return {
        success: false,
        createdFiles,
        updatedFiles,
        validationErrors: validationResult.errors
          .filter(e => e.severity === 'error')
          .map(e => `${e.file ?? ''}: ${e.message}`),
        warnings: validationResult.warnings,
        itemResults,
      };
    }

    return {
      success: true,
      createdFiles,
      updatedFiles,
      validationErrors: [],
      warnings: validationResult.warnings,
      loreFiles: await generateLoreStubs(sortedItems, contentDir, fileSnapshots),
      promptFiles: await generatePromptFiles(sortedItems, contentDir, fileSnapshots),
      itemResults,
    };
  } catch (error: any) {
    if (!isScaffolded) {
      await rollbackFiles(fileSnapshots);
    }
    return {
      success: false,
      createdFiles,
      updatedFiles,
      validationErrors: [],
      warnings: [],
      error: error.message,
    };
  }
}

