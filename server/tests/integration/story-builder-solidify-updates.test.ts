/**
 * Integration test — Approve & Solidify migrates every file the plan wrote:
 * created, updated, and existing files changed only by a link.
 *
 * Real OLTP rows and real file writes. Isolation: private UUIDs, a temp content dir
 * via a process.cwd spy (re-created per test because restoreMocks strips it), rows
 * removed in afterAll. Dialogue publishing, compiling and snapshots need MinIO (and
 * compiling covers every tree in the shared DB), so those are stubbed.
 */
import { describe, test, expect, beforeAll, afterAll, beforeEach, jest } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as yaml from 'js-yaml';
import { oltpPool, queryOLTP } from '@las-flores/infra';

jest.mock('../../src/services/AdminEventEmitter.js', () => ({ emitAdminEvent: jest.fn() }));
jest.mock('../../src/content/compiler.js', () => ({
  compileAllDialogueTrees: async () => ({ trees: 0, chunks: 0, failed: 0 }),
}));
jest.mock('../../src/services/ContentPublishService.js', () => ({
  publishDialogueTree: async () => 'http://minio/solidify_upd_dialogue.json',
}));
jest.mock('../../src/services/SnapshotService.js', () => ({
  buildSnapshotsForAllTrees: async () => ({ totalTrees: 0, totalSnapshots: 0, errors: [] }),
}));

import { migrateContent } from '../../src/content/migrate.js';
import { closeMigrationPatch, openMigrationPatch } from '../../src/services/MigrationPatchService.js';
import { listRevisions, recordMigrationCanon, rejectPatch, rollbackPatch } from '../../src/services/RevisionService.js';
import { migrateStagedPlan } from '../../src/services/StoryBuilderMigration.js';
import { runSolidify } from '../../src/services/StoryBuilderSolidify.js';
import { stagePlan } from '../../src/services/StoryBuilderPlanOps.js';

// Dedicated synthetic UUIDs (collision-avoidance): used by no other suite.
const PLAN_ID = 'e5500000-0000-4000-8000-0000000000a1';
const CHAR_ID = 'e5500000-0000-4000-8000-0000000000a2';
const LINKED_ID = 'e5500000-0000-4000-8000-0000000000a3';
const DIALOGUE_ID = 'e5500000-0000-4000-8000-0000000000a4';
const STRAY_ID = 'e5500000-0000-4000-8000-0000000000a5';
const NEW_ID = 'e5500000-0000-4000-8000-0000000000a7';
const JOB_ID = 'e5500000-0000-4000-8000-0000000000a6';
const DISTRICT_ID = 'e5500000-0000-4000-8000-0000000000a8';
const SCENE_ID = 'e5500000-0000-4000-8000-0000000000a9';
const OVERLAY_ID = 'e5500000-0000-4000-8000-0000000000aa';
const DISTRICT = 'Solidify Upd District';

const base = { assetNeeds: [], dependsOn: [] };
const updateCharacter = {
  ...base, id: CHAR_ID, type: 'character', action: 'update', name: 'Upd Clerk', slug: 'solidify_upd_clerk',
  fields: { title: 'New title' },
};
// No fields: only the link below changes this file.
const linkedCharacter = {
  ...base, id: LINKED_ID, type: 'character', action: 'update', name: 'Upd Linked', slug: 'solidify_upd_linked', fields: {},
};
const existingDialogue = {
  ...base, id: DIALOGUE_ID, type: 'dialogue', action: 'update', name: 'Upd Talk', slug: 'solidify_upd_talk', fields: {},
};
const createCharacter = {
  ...base, id: NEW_ID, type: 'character', action: 'create', name: 'Upd New', slug: 'solidify_upd_new',
  fields: {
    title: 'Created', description: 'Fixture character.',
    metadata: { type: 'human', role: 'npc', faction: 'none', personality: 'calm' },
  },
};
const plan = (items: unknown[], links: unknown[] = []): any => ({
  id: PLAN_ID, description: 'Solidify updates fixture', status: 'approved', items, links,
});
const mixedPlan = plan(
  [updateCharacter, linkedCharacter, existingDialogue, createCharacter],
  [{ fromItem: LINKED_ID, toItem: DIALOGUE_ID, field: 'available_dialogues', action: 'add' }],
);

let tmpDir: string;
let contentDir: string;

async function cleanRows(): Promise<void> {
  const ids = [CHAR_ID, LINKED_ID, DIALOGUE_ID, STRAY_ID, NEW_ID, SCENE_ID, OVERLAY_ID];
  await queryOLTP('DELETE FROM planning.canon_revisions WHERE entity_id = ANY($1::uuid[]) OR plan_id = $2', [ids, PLAN_ID]);
  await queryOLTP('DELETE FROM planning.patches WHERE plan_id = $1', [PLAN_ID]);
  await queryOLTP('DELETE FROM planning.job_runs WHERE plan_id = $1', [PLAN_ID]);
  await queryOLTP('DELETE FROM planning.plans WHERE id = $1', [PLAN_ID]);
  await queryOLTP('DELETE FROM dialogue_trees WHERE id = $1', [DIALOGUE_ID]);
  await queryOLTP('DELETE FROM scenes WHERE id = $1', [SCENE_ID]);
  await queryOLTP('DELETE FROM characters WHERE id = ANY($1::uuid[])', [ids]);
  await queryOLTP(
    `DELETE FROM planning.canon_revisions
      WHERE entity_type = 'map_tile' AND entity_id IN (SELECT id FROM map_tiles WHERE district_id = $1)`,
    [DISTRICT_ID],
  );
  await queryOLTP('DELETE FROM map_tiles WHERE district_id = $1', [DISTRICT_ID]);
  await queryOLTP('DELETE FROM districts WHERE id = $1', [DISTRICT_ID]);
  await queryOLTP(`DELETE FROM migration_log WHERE file_path LIKE '%solidify_upd_%'`);
}

async function writeYaml(rel: string, data: Record<string, unknown>): Promise<void> {
  const file = path.join(contentDir, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, yaml.dump(data), 'utf-8');
}

const character = (id: string, name: string) => ({
  id, name, title: 'Old title', description: 'Fixture character.',
  metadata: { type: 'human', role: 'npc', faction: 'none', personality: 'calm' },
});

async function seedPlan(planJson: unknown, status: string): Promise<void> {
  await queryOLTP(
    `INSERT INTO planning.plans (id, description, plan_json, status) VALUES ($1, 'Solidify updates fixture', $2::jsonb, $3)`,
    [PLAN_ID, JSON.stringify(planJson), status],
  );
}

const one = async (sql: string, id: string) => (await queryOLTP<any>(sql, [id])).rows[0];
const planStatus = async () => (await one('SELECT status FROM planning.plans WHERE id = $1', PLAN_ID)).status;
const title = async () => (await one('SELECT title FROM characters WHERE id = $1', CHAR_ID))?.title;
const linkedDialogues = async () =>
  (await one('SELECT available_dialogues FROM characters WHERE id = $1', LINKED_ID))?.available_dialogues;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'solidify-upd-'));
  contentDir = path.join(tmpDir, 'content');
});

afterAll(async () => {
  await cleanRows();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

beforeEach(async () => {
  jest.spyOn(process, 'cwd').mockReturnValue(path.join(tmpDir, 'server'));
  await fs.rm(contentDir, { recursive: true, force: true });
  await cleanRows();
  // Existing canon, migrated the way boot does it: rows, but no canon revisions.
  await writeYaml('characters/solidify_upd_clerk/char_solidify_upd_clerk.yaml', character(CHAR_ID, 'Upd Clerk'));
  await writeYaml('characters/solidify_upd_linked/char_solidify_upd_linked.yaml', character(LINKED_ID, 'Upd Linked'));
  await writeYaml('dialogues/solidify_upd_talk/dialogue_solidify_upd_talk.yaml', {
    id: DIALOGUE_ID, name: 'Upd Talk', description: 'Fixture dialogue.', start_node_id: 'start',
    nodes: { start: { id: 'start', type: 'narrator', text: 'Fixture line.', is_end: true } },
  });
  expect((await migrateContent(contentDir)).errors).toEqual([]);
});

describe('Approve & Solidify migrates every file the plan wrote', () => {
  test('created, updated and link-only files all reach the database', async () => {
    await seedPlan(mixedPlan, 'pending');
    await runSolidify(PLAN_ID);

    expect(await planStatus()).toBe('verified');
    expect(await one('SELECT title FROM characters WHERE id = $1', NEW_ID)).toEqual({ title: 'Created' });
    expect(await title()).toBe('New title');
    expect(await linkedDialogues()).toEqual([DIALOGUE_ID]);
  });

  test('a resumed run migrates updates too', async () => {
    await seedPlan(mixedPlan, 'failed');
    const stage = await stagePlan(mixedPlan, PLAN_ID);
    expect(stage).toMatchObject({ success: true, validationErrors: [] });
    await queryOLTP(
      `INSERT INTO planning.job_runs (id, plan_id, job_type, status, committed_stages, partial_result)
       VALUES ($1, $2, 'solidify', 'running', '["harness","staging","publish","staged"]'::jsonb, $3::jsonb)`,
      [JOB_ID, PLAN_ID, JSON.stringify({ stage, publish: { success: true, published: [], errors: [] } })],
    );
    await runSolidify(PLAN_ID, undefined, JOB_ID);

    expect(await planStatus()).toBe('verified');
    expect(await title()).toBe('New title');
    expect(await linkedDialogues()).toEqual([DIALOGUE_ID]);
  });

  test('an update-only plan migrates its own file and nothing else', async () => {
    await writeYaml('characters/solidify_upd_stray/char_solidify_upd_stray.yaml', character(STRAY_ID, 'Upd Stray'));
    await seedPlan(plan([updateCharacter]), 'pending');
    await runSolidify(PLAN_ID);

    expect(await planStatus()).toBe('verified');
    expect(await title()).toBe('New title');
    expect(await one('SELECT id FROM characters WHERE id = $1', STRAY_ID)).toBeUndefined();
  });

  test('rolling back the plan restores updated entities and removes created ones', async () => {
    await seedPlan(mixedPlan, 'pending');
    await runSolidify(PLAN_ID);
    const patch = await one('SELECT id FROM planning.patches WHERE plan_id = $1', PLAN_ID);
    await rollbackPatch(patch.id);

    expect(await title()).toBe('Old title');
    expect(await linkedDialogues()).toEqual([]);
    expect(await one('SELECT id FROM characters WHERE id = $1', NEW_ID)).toBeUndefined();
  });
});

// POST /plans/:id/migrate passes no file list, so it migrates every changed file.
describe('Rolling back a manual migrate of the whole content dir', () => {
  const strayFile = 'characters/solidify_upd_stray/char_solidify_upd_stray.yaml';
  const mapFile = 'maps/solidify_upd_map/map_solidify_upd_map.yaml';
  const tile = (x: number, terrain_type: string) => ({ x, y: 0, terrain_type, rotation: 0, is_flipped: false });
  const tiles = async () => (await queryOLTP<any>(
    'SELECT x, terrain_type FROM map_tiles WHERE district_id = $1 ORDER BY x', [DISTRICT_ID],
  )).rows;

  test('restores entities outside the plan and removes only rows the migration inserted', async () => {
    await queryOLTP(
      `INSERT INTO districts (id, name, slug, x, y) VALUES ($1, $2, 'solidify-upd-district', 0, 0)`,
      [DISTRICT_ID, DISTRICT],
    );
    await writeYaml(strayFile, character(STRAY_ID, 'Upd Stray'));
    await writeYaml(mapFile, { district: DISTRICT, tiles: [tile(0, 'old')] });
    expect((await migrateContent(contentDir)).errors).toEqual([]);

    // Edited on disk since the last migration, by someone other than the plan.
    await writeYaml(strayFile, { ...character(STRAY_ID, 'Upd Stray'), title: 'Edited title' });
    await writeYaml(mapFile, { district: DISTRICT, tiles: [tile(0, 'new'), tile(1, 'new')] });
    const createPlan = plan([createCharacter]);
    await seedPlan(createPlan, 'staged');
    expect(await stagePlan(createPlan, PLAN_ID)).toMatchObject({ success: true });
    expect(await migrateStagedPlan(PLAN_ID)).toMatchObject({ success: true });

    const strayTitle = () => one('SELECT title FROM characters WHERE id = $1', STRAY_ID);
    expect(await strayTitle()).toEqual({ title: 'Edited title' });
    expect(await tiles()).toEqual([{ x: 0, terrain_type: 'new' }, { x: 1, terrain_type: 'new' }]);

    const patch = await one('SELECT id FROM planning.patches WHERE plan_id = $1', PLAN_ID);
    const result = await rollbackPatch(patch.id);

    expect(await strayTitle()).toEqual({ title: 'Old title' });
    expect(await tiles()).toEqual([{ x: 0, terrain_type: 'old' }]);
    expect(await one('SELECT id FROM characters WHERE id = $1', NEW_ID)).toBeUndefined();
    expect(result.skipped).toEqual([]);
  });

  test.each(['before its first write', 'after its last write'])('can be rolled back when the server died %s', async (moment) => {
    await queryOLTP(
      `INSERT INTO districts (id, name, slug, x, y) VALUES ($1, $2, 'solidify-upd-district', 0, 0)`,
      [DISTRICT_ID, DISTRICT],
    );
    await writeYaml(mapFile, { district: DISTRICT, tiles: [tile(0, 'old')] });
    expect((await migrateContent(contentDir)).errors).toEqual([]);
    await writeYaml(mapFile, { district: DISTRICT, tiles: [tile(0, 'new'), tile(1, 'new')] });
    await seedPlan(mixedPlan, 'staged');
    expect(await stagePlan(mixedPlan, PLAN_ID)).toMatchObject({ success: true });

    const died = migrateContent(contentDir, undefined, {
      openCanon: async (pending) => {
        await openMigrationPatch(PLAN_ID, pending);
        if (moment === 'before its first write') throw new Error('server died');
      },
      recordCanon: async () => { throw new Error('server died'); },
    });
    if (moment === 'before its first write') {
      expect(await died).toMatchObject({ success: false, filesProcessed: 0, errors: ['Migration failed: server died'] });
    } else {
      await expect(died).rejects.toThrow('server died');
    }
    // On restart, the boot migration runs before the plan's job resumes.
    expect((await migrateContent(contentDir)).errors).toEqual([]);
    expect([await title(), await tiles()]).toEqual(['New title', [{ x: 0, terrain_type: 'new' }, { x: 1, terrain_type: 'new' }]]);

    const open = await one('SELECT id FROM planning.patches WHERE plan_id = $1', PLAN_ID);
    await expect(rejectPatch(open.id, 'no')).rejects.toThrow(/interrupted/);

    const resumed = await migrateStagedPlan(PLAN_ID);
    expect(resumed).toMatchObject({ success: true, migrationResult: { filesProcessed: 0 } });
    const patches = (await queryOLTP<any>('SELECT id, status FROM planning.patches WHERE plan_id = $1', [PLAN_ID])).rows;
    expect(patches).toEqual([{ id: open.id, status: 'applied' }]);

    expect((await rollbackPatch(patches[0].id)).skipped).toEqual([]);
    expect(await title()).toBe('Old title');
    expect(await linkedDialogues()).toEqual([]);
    expect(await one('SELECT id FROM characters WHERE id = $1', NEW_ID)).toBeUndefined();
    expect(await tiles()).toEqual([{ x: 0, terrain_type: 'old' }]);
  });

  test('a run that stops at validation keeps the patch of an interrupted one', async () => {
    await seedPlan(plan([updateCharacter]), 'staged');
    await openMigrationPatch(PLAN_ID, [{ contentType: 'character', data: { id: CHAR_ID }, existingIds: [CHAR_ID] }]);
    await writeYaml(strayFile, { id: 'not-a-uuid' });
    expect(await migrateStagedPlan(PLAN_ID)).toMatchObject({ success: false });
    expect(await one('SELECT status FROM planning.patches WHERE plan_id = $1', PLAN_ID)).toEqual({ status: 'proposed' });
  });

  test.each(['new', 'resumed'])('a %s migration that changes nothing leaves no patch', async (kind) => {
    await seedPlan(plan([]), 'staged');
    if (kind === 'resumed') {
      await openMigrationPatch(PLAN_ID, [{ contentType: 'character', data: { id: CHAR_ID }, existingIds: [CHAR_ID] }]);
      expect(await one('SELECT status FROM planning.patches WHERE plan_id = $1', PLAN_ID)).toEqual({ status: 'proposed' });
    }
    expect(await migrateStagedPlan(PLAN_ID)).toMatchObject({ success: true });
    expect(await one('SELECT id FROM planning.patches WHERE plan_id = $1', PLAN_ID)).toBeUndefined();
  });

  test('a patch stays open when one of its entities cannot be recorded', async () => {
    await seedPlan(plan([]), 'staged');
    await openMigrationPatch(PLAN_ID, [{ contentType: 'character', data: { id: NEW_ID }, existingIds: [] }]);
    const { id: patchId } = await one('SELECT id FROM planning.patches WHERE plan_id = $1', PLAN_ID);
    await expect(recordMigrationCanon({
      patchId, planId: PLAN_ID, title: 'fixture', appliedMigrations: [{ contentType: 'character', contentId: NEW_ID, action: 'created' }],
    })).rejects.toThrow(/No snapshot/);
    expect(await one('SELECT status FROM planning.patches WHERE id = $1', patchId)).toEqual({ status: 'proposed' });
  });

  test('an entity created again exactly as before a rollback can be rolled back again', async () => {
    await seedPlan(plan([]), 'staged');
    for (let run = 0; run < 2; run++) {
      await openMigrationPatch(PLAN_ID, [{ contentType: 'character', data: { id: NEW_ID }, existingIds: [] }]);
      const { id: patchId } = await one(`SELECT id FROM planning.patches WHERE plan_id = $1 AND status = 'proposed'`, PLAN_ID);
      await queryOLTP(
        `INSERT INTO characters (id, name, description, created_at, updated_at) VALUES ($1, 'Upd New', 'Same.', '2026-01-01', '2026-01-01')`,
        [NEW_ID],
      );
      await closeMigrationPatch(PLAN_ID, { success: true, filesProcessed: 1, filesSkipped: 0, filesFailed: 0, errors: [], appliedMigrations: [] });
      await rollbackPatch(patchId);
      expect(await one('SELECT id FROM characters WHERE id = $1', NEW_ID)).toBeUndefined();
    }
  });

  test('two files of one run touching the same tile still count as one create', async () => {
    await queryOLTP(
      `INSERT INTO districts (id, name, slug, x, y) VALUES ($1, $2, 'solidify-upd-district', 0, 0)`,
      [DISTRICT_ID, DISTRICT],
    );
    await writeYaml(mapFile, { district: DISTRICT, tiles: [tile(0, 'first')] });
    await writeYaml('maps/solidify_upd_map2/map_solidify_upd_map2.yaml', { district: DISTRICT, tiles: [tile(0, 'second')] });
    await seedPlan(plan([]), 'staged');
    expect(await migrateStagedPlan(PLAN_ID)).toMatchObject({ success: true });
    expect(await tiles()).toHaveLength(1);

    const patch = await one('SELECT id FROM planning.patches WHERE plan_id = $1', PLAN_ID);
    const result = await rollbackPatch(patch.id);
    expect(await tiles()).toEqual([]);
    expect(result.restored).toHaveLength(1);
  });

  test('an unchanged map file is skipped', async () => {
    await queryOLTP(
      `INSERT INTO districts (id, name, slug, x, y) VALUES ($1, $2, 'solidify-upd-district', 0, 0)`,
      [DISTRICT_ID, DISTRICT],
    );
    await writeYaml(mapFile, { district: DISTRICT, tiles: [tile(0, 'old'), tile(1, 'old'), tile(1, 'old')] });
    expect(await migrateContent(contentDir)).toMatchObject({ errors: [], filesProcessed: 1 });
    expect(await migrateContent(contentDir)).toMatchObject({ errors: [], filesProcessed: 0 });
  });

  test.each(['existing', 'new'])('rolls back what a file wrote to a %s scene before it failed', async (kind) => {
    const sceneFile = 'scenes/solidify_upd_scene/scene_solidify_upd_scene.yaml';
    const scene = (description: string, npcs: string[]) => ({
      id: SCENE_ID, name: 'Upd Scene', description, district: DISTRICT, metadata: { npcs },
    });
    await queryOLTP(
      `INSERT INTO districts (id, name, slug, x, y) VALUES ($1, $2, 'solidify-upd-district', 0, 0)`,
      [DISTRICT_ID, DISTRICT],
    );
    if (kind === 'existing') {
      await writeYaml(sceneFile, scene('Old.', []));
      expect((await migrateContent(contentDir)).errors).toEqual([]);
    }
    // The scene row is written first; linking an NPC that does not exist then fails.
    await writeYaml(sceneFile, scene('Changed.', [NEW_ID]));
    await seedPlan(plan([]), 'staged');
    expect(await migrateStagedPlan(PLAN_ID)).toMatchObject({ success: false });
    const description = async () => (await one('SELECT description FROM scenes WHERE id = $1', SCENE_ID))?.description;
    expect(await description()).toBe('Changed.');

    await rollbackPatch((await one('SELECT id FROM planning.patches WHERE plan_id = $1', PLAN_ID)).id);
    expect(await description()).toBe(kind === 'existing' ? 'Old.' : undefined);
  });

  test('two content types sharing an id are both restored', async () => {
    // Same UUID for a character and an overlay: revisions are kept per type and id.
    await queryOLTP(
      `INSERT INTO dialogue_overlays (id, name, target_tree_id, nodes) VALUES ($1, 'Old', $2, '{}')`,
      [CHAR_ID, DIALOGUE_ID],
    );
    const overlay = {
      id: CHAR_ID, name: 'Changed', target_tree_id: DIALOGUE_ID,
      nodes: { extra: { id: 'extra', type: 'narrator', text: 'Extra line.', is_end: true } },
    };
    await writeYaml('overlays/solidify_upd_overlay/overlay_solidify_upd_overlay.yaml', overlay);
    await writeYaml('characters/solidify_upd_clerk/char_solidify_upd_clerk.yaml', { ...character(CHAR_ID, 'Upd Clerk'), title: 'Changed' });
    await seedPlan(plan([]), 'staged');
    expect(await migrateStagedPlan(PLAN_ID)).toMatchObject({ success: true });
    const overlayName = async () => (await one('SELECT name FROM dialogue_overlays WHERE id = $1', CHAR_ID)).name;
    expect([await title(), await overlayName()]).toEqual(['Changed', 'Changed']);

    await rollbackPatch((await one('SELECT id FROM planning.patches WHERE plan_id = $1', PLAN_ID)).id);
    expect([await title(), await overlayName()]).toEqual(['Old title', 'Old']);
  });

  test('unlinks the NPCs the patch added to a scene, and keeps the earlier ones', async () => {
    const sceneFile = 'scenes/solidify_upd_scene/scene_solidify_upd_scene.yaml';
    const scene = (npcs: string[]) => ({
      id: SCENE_ID, name: 'Upd Scene', description: 'Fixture scene.', district: 'Solidify Upd District', metadata: { npcs },
    });
    await queryOLTP(
      `INSERT INTO districts (id, name, slug, x, y) VALUES ($1, $2, 'solidify-upd-district', 0, 0)`,
      [DISTRICT_ID, DISTRICT],
    );
    await queryOLTP(`INSERT INTO characters (id, name, description) VALUES ($1, 'Upd Stray', 'Fixture.')`, [STRAY_ID]);
    // LINKED_ID leaves the YAML in the second run, but its link stays: the patch must not claim it.
    for (const npcs of [[CHAR_ID, LINKED_ID], [CHAR_ID]]) {
      await writeYaml(sceneFile, scene(npcs));
      expect((await migrateContent(contentDir)).errors).toEqual([]);
    }
    await writeYaml(sceneFile, scene([CHAR_ID, LINKED_ID, STRAY_ID]));
    await seedPlan(plan([]), 'staged');
    expect(await migrateStagedPlan(PLAN_ID)).toMatchObject({ success: true });
    const npcs = async () => (await queryOLTP<any>(
      'SELECT character_id FROM scene_characters WHERE scene_id = $1 ORDER BY character_id', [SCENE_ID],
    )).rows.map((row) => row.character_id);
    expect(await npcs()).toEqual([CHAR_ID, LINKED_ID, STRAY_ID]);

    await rollbackPatch((await one('SELECT id FROM planning.patches WHERE plan_id = $1', PLAN_ID)).id);
    expect(await npcs()).toEqual([CHAR_ID, LINKED_ID]);
  });

  test('a scene and a location file with the same id share one history', async () => {
    await queryOLTP(
      `INSERT INTO districts (id, name, slug, x, y) VALUES ($1, $2, 'solidify-upd-district', 0, 0)`,
      [DISTRICT_ID, DISTRICT],
    );
    const shared = { id: SCENE_ID, name: 'Upd Scene', district: DISTRICT };
    const sceneFile = 'scenes/solidify_upd_scene/scene_solidify_upd_scene.yaml';
    await writeYaml(sceneFile, { ...shared, description: 'Old.' });
    expect((await migrateContent(contentDir)).errors).toEqual([]);
    // Older location history, so that location revisions would be handled last if kept apart.
    await queryOLTP(
      `INSERT INTO planning.canon_revisions (entity_type, entity_id, revision_number, content_snapshot, created_at)
       VALUES ('location', $1, 5, '{}', NOW() - INTERVAL '1 day')`,
      [SCENE_ID],
    );

    await writeYaml(sceneFile, { ...shared, description: 'From the scene file.' });
    await writeYaml('districts/solidify_upd/locations/solidify_upd_place/location_solidify_upd_place.yaml', {
      ...shared, type: 'location', description: 'From the location file.',
    });
    await seedPlan(plan([]), 'staged');
    expect(await migrateStagedPlan(PLAN_ID)).toMatchObject({ success: true });
    const description = async () => (await one('SELECT description FROM scenes WHERE id = $1', SCENE_ID)).description;
    expect(await description()).toBe('From the location file.');
    for (const type of ['scene', 'location']) {
      expect((await listRevisions(type, SCENE_ID)).map((r) => [r.entityType, r.revisionNumber]))
        .toEqual([['location', 5], ['scene', 1], ['scene', 2]]);
    }

    const result = await rollbackPatch((await one('SELECT id FROM planning.patches WHERE plan_id = $1', PLAN_ID)).id);
    expect(await description()).toBe('Old.');
    expect(result.restored).toHaveLength(1);
  });

  test.each([['dialogue', DIALOGUE_ID], ['overlay', OVERLAY_ID]])(
    'rolling back a %s drops the text compiled from it', async (contentType, contentId) => {
      await queryOLTP(
        `INSERT INTO dialogue_overlays (id, name, target_tree_id, nodes) VALUES ($1, 'Upd Overlay', $2, '{}')`,
        [OVERLAY_ID, DIALOGUE_ID],
      );
      await seedPlan(plan([]), 'migrated');
      const record = () => recordMigrationCanon({
        planId: PLAN_ID, title: 'fixture', appliedMigrations: [{ contentType, contentId, action: 'updated' }],
      });
      await record();
      // What a migration does after changing the row: a new revision, its chunks, and a snapshot.
      const table = contentType === 'dialogue' ? 'dialogue_trees' : 'dialogue_overlays';
      await queryOLTP(`UPDATE ${table} SET name = 'Changed' WHERE id = $1`, [contentId]);
      const { revision: migrated } = await one('UPDATE dialogue_trees SET revision = revision + 1 WHERE id = $1 RETURNING revision', DIALOGUE_ID);
      await queryOLTP(
        `INSERT INTO dialogue_chunks (tree_id, chunk_key, content_url, revision)
         VALUES ($1, 'start', 'http://minio/x', $2), ($1, '__snapshot_abc_f_neutral', 'http://minio/y', 0)`,
        [DIALOGUE_ID, migrated],
      );
      await rollbackPatch(await record());

      expect((await one(`SELECT name FROM ${table} WHERE id = $1`, contentId)).name).not.toBe('Changed');
      const chunks = (await queryOLTP<any>('SELECT chunk_key, revision FROM dialogue_chunks WHERE tree_id = $1', [DIALOGUE_ID])).rows;
      // Players already on the old chunk keep it; new ones must not find it at the tree's revision.
      expect(chunks).toEqual([{ chunk_key: 'start', revision: migrated }]);
      expect((await one('SELECT revision FROM dialogue_trees WHERE id = $1', DIALOGUE_ID)).revision).toBeGreaterThan(migrated);
    },
  );

  test('records the canon before another migration can start', async () => {
    let free: boolean | undefined;
    await migrateContent(contentDir, undefined, {
      recordCanon: async () => {
        const client = await oltpPool.connect();
        try {
          free = (await client.query(`SELECT pg_try_advisory_lock(hashtext('content_migration')) AS free`)).rows[0].free;
        } finally {
          client.release(true); // drops the lock too, had we got it
        }
      },
    });
    expect(free).toBe(false);
  });

  test('restores the state right before the patch, not an older revision', async () => {
    await seedPlan(plan([updateCharacter]), 'pending');
    await runSolidify(PLAN_ID);
    const clerkFile = 'characters/solidify_upd_clerk/char_solidify_upd_clerk.yaml';
    // A boot migration changes the character after its last revision.
    await writeYaml(clerkFile, { ...character(CHAR_ID, 'Upd Clerk'), title: 'Boot title' });
    expect((await migrateContent(contentDir)).errors).toEqual([]);
    await writeYaml(clerkFile, { ...character(CHAR_ID, 'Upd Clerk'), title: 'Later title' });
    await queryOLTP(`UPDATE planning.plans SET status = 'staged' WHERE id = $1`, [PLAN_ID]);
    expect(await migrateStagedPlan(PLAN_ID)).toMatchObject({ success: true });
    expect(await title()).toBe('Later title');

    const patch = await one('SELECT id FROM planning.patches WHERE plan_id = $1 ORDER BY created_at DESC LIMIT 1', PLAN_ID);
    await rollbackPatch(patch.id);
    expect(await title()).toBe('Boot title');
  });
});
