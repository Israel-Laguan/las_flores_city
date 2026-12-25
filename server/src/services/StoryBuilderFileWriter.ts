import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs/promises';
import * as yaml from 'js-yaml';
import type { ContentPlanItem, ContentLink, AssetNeed } from '@las-flores/shared';
import { fileContentId, generateYaml, hasAuthoredNodes, resolveFilePath } from './ContentSkeletonGenerator.js';
import { withContentFileLock } from './ContentFileLock.js';

// ── Canon guard (M43) ────────────────────────────────────────────────────────
// Every import of this module is audited by
// scripts/check-story-builder-writer-guard.mjs (wired into `npm run lint`).
// Canon entity YAML may only be written inside the migration pipeline
// (stage → migrateContent → PlanVerificationService). Call sites outside the
// pipeline are restricted to non-canon artifacts (.md lore stubs, .prompt.md,
// assets/) via the low-level atomicWriteYaml primitive only.

export interface TopoSortResult {
  sorted: ContentPlanItem[];
  missingDeps: Array<{ itemId: string; itemName: string; missingDepId: string }>;
}

/**
 * What a staging run did to each file, by full path. `original` is the content before the
 * run (null: no file). `written` is what the run last wrote, or null once something else
 * changed the file between two of its writes.
 */
export type FileSnapshots = Map<string, { original: string | null; written: string | null }>;

/** Record a completed write of `written` over `read`, keeping the run's first original. */
function recordWrite(snapshots: FileSnapshots, fullPath: string, read: string | null, written: string): void {
  const prior = snapshots.get(fullPath);
  snapshots.set(fullPath, prior
    ? { original: prior.original, written: prior.written !== null && prior.written === read ? written : null }
    : { original: read, written });
}

async function readIfExists(fullPath: string): Promise<string | null> {
  return fs.readFile(fullPath, 'utf-8').catch((error: any) => {
    if (error?.code === 'ENOENT') return null;
    throw error;
  });
}

// ── Provenance (M54) ─────────────────────────────────────────────────────────
// Every entity YAML the plan writers touch carries `plan_id` + `generated_at`,
// so a file on disk can be traced to its plan before (or without) a migration.
// `planId` is always the planning.plans row id: `plan_json.id` is client-editable.

/**
 * `generated_at` is kept when the same plan rewrites its own file: a fresh
 * timestamp would change the checksum and defeat migrateContent's skip.
 */
function stampProvenance(
  data: Record<string, any>,
  planId: string,
  prior: Record<string, any> = {},
): Record<string, any> {
  const generatedAt = prior.plan_id === planId && typeof prior.generated_at === 'string'
    ? prior.generated_at
    : new Date().toISOString();
  return { ...data, plan_id: planId, generated_at: generatedAt };
}

/**
 * True when the YAML at `fullPath` was last written by this plan for this item.
 * The id must match too: re-exporting a graph plan mints new item ids, and links
 * would then point at ids the existing files don't have. District files have no
 * id; their path already identifies the item.
 */
export async function isWrittenByPlan(fullPath: string, planId: string, itemId: string): Promise<boolean> {
  if (!planId) return false; // an unstamped file must never match a missing id
  try {
    const parsed = yaml.load(await fs.readFile(fullPath, 'utf-8'));
    return isObject(parsed) && parsed.plan_id === planId && (parsed.id === undefined || parsed.id === itemId);
  } catch {
    // Missing, unreadable or malformed: not provably ours.
    return false;
  }
}

/**
 * The authored fields the create template passes through unchanged. Re-staging
 * merges only these: raw fields can hold keys and values the template drops or
 * overrides (nulls, a location's `type`), which would fail validation.
 */
function templatedFields(fields: Record<string, any>, generated: Record<string, any>): Record<string, any> {
  const kept: Record<string, any> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (DEEP_MERGE_KEYS.has(key) && isObject(value) && isObject(generated[key])) {
      kept[key] = templatedFields(value, generated[key]);
    } else if (isDeepStrictEqual(value, generated[key])) {
      kept[key] = value;
    }
  }
  return kept;
}

/** Call it holding the file's lock. */
async function writeCreateItem(
  item: ContentPlanItem,
  fullPath: string,
  filePath: string,
  fileSnapshots: FileSnapshots,
  planId: string,
  allowOverwrite: boolean,
): Promise<void> {
  const generated = yaml.load(generateYaml(item)) as Record<string, any>;
  if (await isWrittenByPlan(fullPath, planId, fileContentId(item))) {
    // Re-staging: merge like an update, so published asset URLs and hand edits
    // made since the first write survive.
    const fields = templatedFields(item.fields, generated);
    if (item.type === 'dialogue' && !hasAuthoredNodes(item) && item.fields.text !== undefined) {
      // The template writes `text` into the start node; keep the other nodes. Take the
      // generated value, so clearing the text gives the same placeholder as a first write.
      const { nodes } = yaml.load(await fs.readFile(fullPath, 'utf-8')) as Record<string, any>;
      const start: string = generated.start_node_id;
      const template = generated.nodes[start];
      fields.nodes = { ...nodes, [start]: { ...(isObject(nodes?.[start]) ? nodes[start] : template), text: template.text } };
    }
    await updateExistingFile({ ...item, fields }, fullPath, filePath, [], fileSnapshots, planId);
    return;
  }
  const original = await readIfExists(fullPath);
  if (original !== null && !allowOverwrite) {
    // Created by someone else after checkCreateConflicts looked.
    throw new Error(`Refusing to overwrite existing file: ${filePath}`);
  }
  const newYaml = yaml.dump(stampProvenance(generated, planId), { lineWidth: -1, noRefs: true });
  await atomicWriteYaml(fullPath, newYaml);
  recordWrite(fileSnapshots, fullPath, original, newYaml);
}

export async function writePlanItems(
  items: ContentPlanItem[],
  contentDir: string,
  createdFiles: string[],
  updatedFiles: string[],
  fileSnapshots: FileSnapshots,
  planId: string,
  allowOverwrite = true,
): Promise<Array<{ itemId: string; name: string; status: 'success' | 'failed'; error?: string; filePath?: string }>> {
  const itemResults: Array<{ itemId: string; name: string; status: 'success' | 'failed'; error?: string; filePath?: string }> = [];
  const failedIds = new Set<string>();

  for (const item of items) {
    // Skip items whose dependencies failed
    const hasFailedDep = item.dependsOn.some(depId => failedIds.has(depId));
    if (hasFailedDep) {
      itemResults.push({
        itemId: item.id,
        name: item.name,
        status: 'failed',
        error: 'Skipped due to failed dependency',
      });
      failedIds.add(item.id);
      continue;
    }

    try {
      const filePath = resolveFilePath(item);
      const fullPath = path.join(contentDir, filePath);

      await withContentFileLock(fullPath, async () => {
        if (item.action === 'create') {
          await writeCreateItem(item, fullPath, filePath, fileSnapshots, planId, allowOverwrite);
          createdFiles.push(filePath);
        } else if (item.action === 'update') {
          await updateExistingFile(item, fullPath, filePath, updatedFiles, fileSnapshots, planId);
        } else {
          throw new Error(`Unsupported plan action: ${item.action}`);
        }
      });

      itemResults.push({ itemId: item.id, name: item.name, status: 'success', filePath });
    } catch (error: any) {
      itemResults.push({ itemId: item.id, name: item.name, status: 'failed', error: error.message });
      failedIds.add(item.id);
    }
  }

  return itemResults;
}

/** Call it holding the file's lock. */
export async function updateExistingFile(
  item: ContentPlanItem,
  fullPath: string,
  filePath: string,
  updatedFiles: string[],
  fileSnapshots: FileSnapshots,
  planId: string,
): Promise<void> {
  try {
    await fs.access(fullPath);
  } catch (error: any) {
    if (error?.code === 'ENOENT') {
      throw new Error(`Cannot update non-existent file: ${filePath}`);
    }
    throw error;
  }
  if (!item.fields || Object.keys(item.fields).length === 0) return;

  const originalContent = await fs.readFile(fullPath, 'utf-8');
  const parsed = yaml.load(originalContent);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Expected a YAML object in ${filePath}`);
  }
  // Deep-merge known nested keys so updates don't drop existing data. Only the
  // explicitly-merged keys recurse; everything else is overridden by source.
  const original = parsed as Record<string, any>;
  const updatedData = stampProvenance(deepMergeFields(original, item.fields), planId, original);
  const updatedYaml = yaml.dump(updatedData, { lineWidth: -1, noRefs: true });
  await atomicWriteYaml(fullPath, updatedYaml);
  recordWrite(fileSnapshots, fullPath, originalContent, updatedYaml);
  updatedFiles.push(filePath);
}

/**
 * Merge `fields` onto an existing YAML object. Keys in `DEEP_MERGE_KEYS` that
 * are plain objects on *both* sides are merged recursively; all other values
 * are overridden by the source. Arrays (including `nodes`) are replaced whole.
 */
const DEEP_MERGE_KEYS = new Set(['metadata', 'asset_paths', 'conditions']);

function isObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function mergeObjects(
  target: Record<string, any>,
  source: Record<string, any>,
): Record<string, any> {
  const result = { ...target };
  for (const [key, value] of Object.entries(source)) {
    result[key] =
      isObject(value) && isObject(result[key])
        ? mergeObjects(result[key], value)
        : value;
  }
  return result;
}

export function deepMergeFields(
  target: Record<string, any>,
  source: Record<string, any>,
): Record<string, any> {
  const result: Record<string, any> = { ...target };
  for (const [key, value] of Object.entries(source)) {
    if (
      DEEP_MERGE_KEYS.has(key) &&
      isObject(value) &&
      isObject(result[key])
    ) {
      result[key] = mergeObjects(result[key], value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Undo a run's writes. A file something else changed since is left as it is: restoring
 * the snapshot would erase that change. It then keeps the failed plan's fields too.
 */
export async function rollbackFiles(snapshots: FileSnapshots): Promise<void> {
  for (const [fullPath, { original, written }] of snapshots) {
    try {
      await withContentFileLock(fullPath, async () => {
        if (written === null || await readIfExists(fullPath) !== written) {
          console.warn(`[story-builder] Not rolled back, changed since staging wrote it: ${fullPath}`);
        } else if (original === null) {
          // Newly created file — delete it
          await fs.unlink(fullPath);
        } else {
          // Updated file — restore original content
          await atomicWriteYaml(fullPath, original);
        }
      });
    } catch (error) {
      // Best-effort rollback; log but don't throw
      console.error(`[story-builder] Rollback failed for ${fullPath}:`, error);
    }
  }
}

export function collectAssetTasks(items: ContentPlanItem[]): Array<{ item: ContentPlanItem; needs: AssetNeed[] }> {
  return items
    .filter(item => item.assetNeeds.length > 0)
    .map(item => ({ item, needs: item.assetNeeds }));
}

export function topologicalSort(items: ContentPlanItem[]): TopoSortResult {
  const itemMap = new Map(items.map(i => [i.id, i]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const result: ContentPlanItem[] = [];
  const missingDeps: TopoSortResult['missingDeps'] = [];

  function visit(item: ContentPlanItem) {
    if (visiting.has(item.id)) {
      throw new Error(`Circular dependency detected involving item: ${item.name}`);
    }
    if (visited.has(item.id)) return;

    visiting.add(item.id);
    for (const depId of item.dependsOn) {
      const dep = itemMap.get(depId);
      if (!dep) {
        missingDeps.push({ itemId: item.id, itemName: item.name, missingDepId: depId });
        continue;
      }
      visit(dep);
    }
    visiting.delete(item.id);
    visited.add(item.id);
    result.push(item);
  }

  for (const item of items) {
    visit(item);
  }

  return { sorted: result, missingDeps };
}

export async function atomicWriteYaml(fullPath: string, content: string): Promise<void> {
  const dir = path.dirname(fullPath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${fullPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await fs.writeFile(tmpPath, content, 'utf-8');
    await fs.rename(tmpPath, fullPath);
  } catch (error) {
    try {
      await fs.unlink(tmpPath);
    } catch {
      // Ignore unlink error if file didn't exist
    }
    throw error;
  }
}

export async function applyLink(
  link: ContentLink,
  items: ContentPlanItem[],
  contentDir: string,
  fileSnapshots: FileSnapshots,
  planId: string,
): Promise<void> {
  const fromItem = items.find(i => i.id === link.fromItem);
  if (!fromItem) {
    throw new Error(`Link references unknown source item: ${link.fromItem}`);
  }

  const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  if (DANGEROUS_KEYS.has(link.field)) {
    throw new Error(`Invalid link field: ${link.field}`);
  }

  const targetPath = path.join(contentDir, resolveFilePath(fromItem));
  await withContentFileLock(targetPath, () => writeLink(link, targetPath, fileSnapshots, planId));
}

async function writeLink(
  link: ContentLink,
  targetPath: string,
  fileSnapshots: FileSnapshots,
  planId: string,
): Promise<void> {
  const content = await fs.readFile(targetPath, 'utf-8');
  const parsed = yaml.load(content);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Expected a YAML object in ${targetPath}`);
  }
  const data = parsed as Record<string, any>;

  if (link.action === 'add') {
    if (data[link.field] === undefined) {
      data[link.field] = [];
    } else if (!Array.isArray(data[link.field])) {
      throw new Error(`Expected array field "${link.field}" in ${targetPath}`);
    }
    if (!data[link.field].includes(link.toItem)) {
      data[link.field].push(link.toItem);
    }
  } else if (link.action === 'set') {
    if (data[link.field] === link.toItem) {
      // Already set — idempotent no-op (M22).
      return;
    }
    data[link.field] = link.toItem;
  }

  const updatedYaml = yaml.dump(stampProvenance(data, planId, data), { lineWidth: -1, noRefs: true });
  await atomicWriteYaml(targetPath, updatedYaml);
  recordWrite(fileSnapshots, targetPath, content, updatedYaml);
}
