import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import * as jsYaml from 'js-yaml';
import { authAndAdminMiddleware } from '../middleware/adminAuth.js';
import { contentVersion, resolveContentDir, validateContentPath } from './admin-content.helpers.js';
import { getCache, setCache, invalidatePattern } from '@las-flores/infra';

/**
 * Admin Content Resolver Router
 *
 * Read-only endpoint that resolves a DB entity `id` → its canonical YAML file
 * path + parsed object. This bridges id-based detail/list pages
 * (`GET /admin/<type>/:id`) with the path-based YAML write surface
 * (`PUT /admin/content/file`).
 *
 * Canonical source of truth is the YAML under `content/`; the server migrates
 * YAML → DB. This resolver never edits the DB (see AGENTS.md content-layering
 * contract).
 *
 * All routes require admin/developer role (authAndAdminMiddleware).
 */
export const adminContentResolverRouter = express.Router();

adminContentResolverRouter.use(authAndAdminMiddleware);

// ---------------------------------------------------------------------------
// Content resolver cache via shared Redis layer (per AGENTS.md hard constraints).
// Caches only which file holds an id (30-second TTL). The file itself is read every time: a cached
// copy could be older than the file, and its `version` would make the next save fail.
// ---------------------------------------------------------------------------

/** Exported so the write routes (PUT /file, POST /link) can invalidate stale entries. */
export async function invalidateContentResolverCache(): Promise<void> {
  await invalidatePattern('content-resolver:*');
}

// ---------------------------------------------------------------------------
// Type → content search roots
// ---------------------------------------------------------------------------
interface TypeConfig {
  roots: string[];
  pathTest?: (relPath: string) => boolean;
  /** Array of keys at the document root whose values are arrays of objects with `id` fields.
   *  If set, the resolver also searches these nested arrays for matching IDs,
   *  in addition to the root-level `id` check. */
  idArrays?: string[];
  /** Root-level key that identifies the entity. Defaults to `id`. Districts have no
   *  UUID in YAML (rows come from migrations), so they are keyed by `slug`. */
  idKey?: string;
}

const TYPE_CONFIG: Record<string, TypeConfig> = {
  // content/characters/<slug>/char_<slug>.yaml
  character: { roots: ['characters'] },
  // content/scenes/<slug>/scene_<slug>.yaml
  scene: { roots: ['scenes'] },
  // content/stories/<slug>/<slug>.yaml — beats-based story arc files with root id
  story: { roots: ['stories'] },
  // content/missions/<slug>/mission_<slug>.yaml — IDs nested under missions[]
  mission: { roots: ['missions'], idArrays: ['missions'] },
  // content/overlays/<slug>/overlay_<slug>.yaml (or flat overlay_<slug>.yaml)
  overlay: { roots: ['overlays'] },
  // content/dialogues/<slug>.yaml (flat files)
  dialogue: { roots: ['dialogues'] },
  // content/vault/<slug>.yaml (flat files) — IDs nested under vault_items[]
  vault: { roots: ['vault'], idArrays: ['vault_items'] },
  // content/districts/<district>/locations/<slug>/location_<slug>.yaml (nested)
  location: { roots: ['districts'], pathTest: (rel) => rel.includes('/locations/') },
  // content/districts/<slug>/district_<slug>.yaml (SC-309c) — keyed by `slug`
  district: { roots: ['districts'], pathTest: (rel) => !rel.includes('/locations/'), idKey: 'slug' },
};

// ---------------------------------------------------------------------------
// Filesystem scan
// ---------------------------------------------------------------------------
interface ResolvedContent {
  path: string;
  yaml: unknown;
  /** Version of the whole file, which PUT /admin/content/file needs to replace it. */
  version: string;
}

/** The entity in one file, or null if the file is missing, unparseable or holds another entity. */
async function readContentFile(type: string, id: string, relPath: string): Promise<ResolvedContent | null> {
  const config = TYPE_CONFIG[type];
  try {
    const raw = await fs.promises.readFile(path.resolve(resolveContentDir(), relPath), 'utf-8');
    const parsed = jsYaml.load(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    // Root-level id first (e.g. character, scene, overlay, dialogue, beats-based story, location)
    if (parsed[config.idKey ?? 'id'] === id) {
      return { path: relPath, yaml: parsed, version: contentVersion(raw) };
    }
    // Then nested arrays (e.g. missions[], vault_items[])
    for (const key of config.idArrays ?? []) {
      const items = parsed[key];
      const item = Array.isArray(items) ? items.find((entry) => entry?.id === id) : undefined;
      if (item) return { path: relPath, yaml: item, version: contentVersion(raw) };
    }
  } catch {
    // Skip unreadable files rather than failing the whole request.
  }
  return null;
}

async function findContentFile(
  type: string,
  id: string,
): Promise<ResolvedContent | null> {
  const config = TYPE_CONFIG[type];
  const contentDir = resolveContentDir();

  try {
    await fs.promises.access(contentDir);
  } catch {
    return null;
  }

  const candidates: string[] = [];
  for (const root of config.roots) {
    const rootDir = path.join(contentDir, root);
    try {
      await fs.promises.access(rootDir);
    } catch {
      // Skip roots that don't exist rather than failing the whole request.
      continue;
    }
    const dirents = await fs.promises.readdir(rootDir, {
      withFileTypes: true,
      recursive: true,
    });
    for (const dirent of dirents) {
      if (!dirent.isFile()) continue;
      if (!dirent.name.endsWith('.yaml')) continue;
      const absolutePath = path.join(dirent.parentPath, dirent.name);
      const relWithinRoot = path.relative(rootDir, absolutePath).split(path.sep).join('/');
      const fullRelPath = `${root}/${relWithinRoot}`;
      if (config.pathTest && !config.pathTest(fullRelPath)) continue;
      candidates.push(fullRelPath);
    }
  }

  for (const relPath of candidates) {
    const found = await readContentFile(type, id, relPath);
    if (found) return found;
  }

  return null;
}

// ---------------------------------------------------------------------------
// GET /admin/content/by-id?type=<type>&id=<uuid>
// ---------------------------------------------------------------------------
adminContentResolverRouter.get('/by-id', async (req, res) => {
  const type = req.query.type;
  const id = req.query.id;

  if (typeof type !== 'string' || !type || !Object.prototype.hasOwnProperty.call(TYPE_CONFIG, type)) {
    res.status(400).json({
      success: false,
      error: `type must be one of: ${Object.keys(TYPE_CONFIG).join(', ')}`,
      timestamp: new Date().toISOString(),
    });
    return;
  }

  if (typeof id !== 'string' || id.trim() === '') {
    res.status(400).json({
      success: false,
      error: 'id must be a non-empty string',
      timestamp: new Date().toISOString(),
    });
    return;
  }

  const key = `content-resolver:path:${type}:${id}`;
  const cachedPath = await getCache<string>(key);
  const cached = cachedPath && await readContentFile(type, id, cachedPath);
  if (cached) {
    res.json({
      success: true,
      data: cached,
      timestamp: new Date().toISOString(),
    });
    return;
  }

  try {
    const found = await findContentFile(type, id);
    if (!found) {
      res.status(404).json({
        success: false,
        error: `No content file found for type '${type}' with id '${id}'`,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const pathCheck = validateContentPath(found.path);
    if (!pathCheck.valid) {
      res.status(500).json({
        success: false,
        error: `Resolved path failed validation: ${pathCheck.reason}`,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    await setCache(key, found.path, 30);

    res.json({
      success: true,
      data: found,
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error('[admin-content-resolver] by-id error:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to resolve content file',
      timestamp: new Date().toISOString(),
    });
  }
});
