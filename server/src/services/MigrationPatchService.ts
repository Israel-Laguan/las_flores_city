// ============================================================
// MigrationPatchService - records a plan migration so it survives a crash
//
// The migration's writes are not one transaction. Before the first one, an open (`proposed`)
// patch lists what the run may create or change. Closing it records what did change. If the
// server dies in between, the next run of the plan closes the same patch: its entities still have
// their baselines, also when the boot migration published the remaining files in the meantime.
// ============================================================

import { isDeepStrictEqual } from 'node:util';
import { uuidv4, type PatchOp } from '@las-flores/shared';
import { queryOLTP } from '@las-flores/infra';
import type { MigrationResult, PendingContent } from '../content/migrate.js';
import { extractContentIds } from '../content/path-utils.js';
import { findExistingContent } from '../content/upsert.js';
import {
  canonType,
  findChangedSinceBaseline,
  isSnapshotable,
  recordBaselineRevisions,
  recordMigrationCanon,
} from './RevisionService.js';

/** Tiles get their id when they are inserted, so new ones are found again by position. */
interface TileFile {
  district: string;
  tiles: Array<{ x: number; y: number }>;
}

interface OpenPatch {
  id: string;
  patch_json: { ops: PatchOp[]; tileFiles: TileFile[] };
}

const opKey = (op: Pick<PatchOp, 'entityType' | 'entityId'>) => `${op.entityType}:${op.entityId}`;

/** `tileFiles` tells it apart from a patch somebody proposed by hand for the same plan. */
async function findOpenPatch(planId: string): Promise<OpenPatch | undefined> {
  const result = await queryOLTP<OpenPatch>(
    `SELECT id, patch_json FROM planning.patches
      WHERE plan_id = $1 AND status = 'proposed' AND patch_json ? 'tileFiles'
      ORDER BY created_at LIMIT 1`,
    [planId],
  );
  return result.rows[0];
}

/** Call before the first write: stores the current rows as baselines and what the run may touch. */
export async function openMigrationPatch(planId: string, pending: PendingContent[], userId?: string): Promise<void> {
  const open = await findOpenPatch(planId);
  const { ops, tileFiles } = open?.patch_json ?? { ops: [], tileFiles: [] };
  const known = new Set(ops.map(opKey));

  for (const { contentType, data, existingIds } of pending) {
    if (!isSnapshotable(contentType)) continue;
    let ids = existingIds;
    if (contentType === 'map_tile') {
      const { district, tiles } = data as unknown as TileFile;
      const tileFile = { district, tiles: tiles.map(({ x, y }) => ({ x, y })) };
      // Listed by an interrupted run: tiles that exist by now may be that run's own.
      if (tileFiles.some((file) => isDeepStrictEqual(file, tileFile))) continue;
      tileFiles.push(tileFile);
    } else {
      ids = extractContentIds(contentType, data);
    }

    const entityType = canonType(contentType);
    const added = [...new Set(ids)].filter((entityId) => !known.has(opKey({ entityType, entityId })));
    await recordBaselineRevisions(contentType, added.filter((id) => existingIds.includes(id)));
    for (const entityId of added) {
      const op: PatchOp = { entityType, entityId, op: existingIds.includes(entityId) ? 'update' : 'create' };
      ops.push(op);
      known.add(opKey(op));
    }
  }

  if (!open && ops.length === 0 && tileFiles.length === 0) return;
  await queryOLTP(
    `INSERT INTO planning.patches (id, plan_id, title, description, patch_json, status, created_by)
     VALUES ($1, $2, $3, 'Migration running, or interrupted: migrate the plan again to finish it', $4::jsonb, 'proposed', $5)
     ON CONFLICT (id) DO UPDATE SET patch_json = EXCLUDED.patch_json`,
    [open?.id ?? uuidv4(), planId, `Migrate plan ${planId}`, JSON.stringify({ ops, tileFiles }), userId || null],
  );
}

/**
 * M24: record the canon changes of a migration as a patch + per-entity canon revisions, so
 * rollback is a lookup, not inverse reasoning. A failed migration is recorded too: earlier files
 * may already be committed. Best-effort: it must neither fail the migration nor mask its error.
 */
export async function closeMigrationPatch(planId: string, result: MigrationResult, userId?: string): Promise<void> {
  try {
    const open = await findOpenPatch(planId);
    if (!open) return;
    const { ops, tileFiles } = open.patch_json;
    const known = new Set(ops.map(opKey));
    for (const tileFile of tileFiles) {
      for (const entityId of await findExistingContent('map_tile', tileFile)) {
        const op: PatchOp = { entityType: 'map_tile', entityId, op: 'create' };
        if (known.has(opKey(op))) continue;
        ops.push(op);
        known.add(opKey(op));
      }
    }

    const changed = new Set<string>();
    for (const entityType of new Set(ops.map((op) => op.entityType))) {
      const ofType = ops.filter((op) => op.entityType === entityType);
      const createdIds = ofType.filter((op) => op.op === 'create').map((op) => op.entityId);
      for (const entityId of await findChangedSinceBaseline(entityType, ofType.map((op) => op.entityId), createdIds)) changed.add(opKey({ entityType, entityId }));
    }
    if (changed.size === 0) {
      await queryOLTP('DELETE FROM planning.patches WHERE id = $1', [open.id]);
      return;
    }

    await recordMigrationCanon({
      patchId: open.id,
      planId,
      title: `Migrate plan ${planId}${result.success ? '' : ' (partial)'}`,
      description: `Snapshot canon produced by content migration for plan ${planId}`
        + (result.success ? '' : ` (partial — migration failed, ${result.filesProcessed} file(s) succeeded)`),
      userId,
      appliedMigrations: ops.filter((op) => changed.has(opKey(op))).map((op) => ({
        contentType: op.entityType, contentId: op.entityId, action: op.op === 'create' ? 'created' : 'updated',
      })),
    });
  } catch (err: any) {
    console.warn(`[revision] Could not record migration canon for plan ${planId}:`, err?.message);
  }
}
