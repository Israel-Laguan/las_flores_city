/**
 * Integration test — plan→migration effectiveness (M43).
 *
 * Exercises the complete scoped flow end-to-end:
 *   PlanTemplateBuilders (mission/location) → ContentPlan →
 *   StoryBuilderFileWriter.writePlanItems/applyLink inside executePlan →
 *   migrateContent (real OLTP) → PlanVerificationService.verifyPlanCrossReferences.
 *
 * Covered acceptance criteria:
 *   1. Mission and location plans solidify into migrated rows with correct links
 *      (mysteries row + scenes row resolving to the right districts.id).
 *   2. Re-running the same plan is idempotent — no ghost files, no duplicate rows,
 *      migration_log checksum-skips unchanged files.
 *   3. An invalid (XSS) plan fails validation WITHOUT mutating canon — created
 *      files are rolled back and no DB rows appear.
 *
 * Isolation per AGENTS.md: dedicated synthetic UUIDs, file writes redirected to a
 * temp content dir via a process.cwd spy (re-created in beforeEach because jest
 * restoreMocks strips beforeAll spies between tests), cleanup in afterAll.
 */
import { describe, test, expect, beforeAll, afterAll, beforeEach, jest } from '@jest/globals';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { oltpPool, closeConnections } from '@las-flores/infra';

import {
  buildMissionTemplatePlan,
  buildLocationTemplatePlan,
} from '../../src/services/PlanTemplateBuilders.js';
import type { ContentPlan, DialogueNode } from '@las-flores/shared';
import { waitForSolidifyEnd } from '../helpers/solidifyDone.js';
import * as migration from '../../src/content/migrate.js';
import { executePlan } from '../../src/services/StoryBuilderPlanOps.js';
import { approveAndSolidifyPlan } from '../../src/services/StoryBuilderOrchestrator.js';
import { generateLoreStubs } from '../../src/services/StoryBuilderLore.js';
import { verifyPlanCrossReferences } from '../../src/services/PlanVerificationService.js';
import { publishDialogueTree } from '../../src/services/ContentPublishService.js';
import { deleteFromMinio } from '../../src/services/StorageService.js';

// Dedicated synthetic IDs (collision-avoidance per AGENTS.md).
const MISSION_ID = 'e4300000-0000-4000-8000-0000000000a1';
const LOCATION_ID = 'e4300000-0000-4000-8000-0000000000a2';
const BAD_MISSION_ID = 'e4300000-0000-4000-8000-0000000000a3';
const FIXTURE_TREE_ID = 'e4300000-0000-4000-8000-0000000000a4';
// One create item per type, for 'solidifies the text-only types'.
const NEW_ITEM_IDS = {
  dialogue: 'e4300000-0000-4000-8000-0000000000b1',
  gig: 'e4300000-0000-4000-8000-0000000000b2',
  vault: 'e4300000-0000-4000-8000-0000000000b3',
  shop_item: 'e4300000-0000-4000-8000-0000000000b4',
  story_beat: 'e4300000-0000-4000-8000-0000000000b5',
} as const;
// A plan approved through the real route, which edits the gig above and adds this one.
const APPROVED_PLAN_ID = 'e4300000-0000-4000-8000-0000000000e1';
const SECOND_GIG_ID = 'e4300000-0000-4000-8000-0000000000e2';
const BEAT_SLUG = 'm43_pipeline_story_beat';
const DISTRICT_NAME = 'M43 Pipeline Fixture District';

// Controlled dialogue set: a single 2-node tree with no overlays, so the
// post-migration compile + snapshot work in executePlan costs 1 chunk + 6
// snapshots instead of all ~59 canon trees (~1400 snapshots).
const FIXTURE_NODES: Record<string, DialogueNode> = {
  start: {
    id: 'start',
    type: 'narrator',
    text: 'Fixture start',
    choices: [{ id: 'c1', text: 'Go', next_node_id: 'end' }],
  },
  end: { id: 'end', type: 'narrator', text: 'Fixture end', is_end: true },
};

// Shared lazy OLTP pool from @las-flores/infra (sanctioned access pattern).
let tmpDir: string;
let contentDir: string;
let cwdSpy: any;

function combinedPlan(): ContentPlan {
  const mission = buildMissionTemplatePlan({
    name: 'M43 Pipeline Mission',
    slug: 'm43_pipeline_mission',
    description: 'Recover the ledger before the syndicate notices.',
  });
  const location = buildLocationTemplatePlan({
    name: 'M43 Pipeline Annex',
    slug: 'm43_pipeline_location',
    district: DISTRICT_NAME,
    description: 'A flooded records annex used as a dead drop.',
    tags: ['fixture'],
  });
  const plan: ContentPlan = {
    ...mission,
    items: [location.items[0], mission.items[0]],
    links: [],
  };
  plan.items[1].id = MISSION_ID;
  plan.items[0].id = LOCATION_ID;
  return plan;
}

async function listFilesRecursive(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(d: string): Promise<void> {
    for (const entry of await fs.readdir(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out.push(path.relative(contentDir, full));
    }
  }
  await walk(dir);
  return out.sort();
}

async function clearDbState(): Promise<void> {
  // Collect MinIO pointers BEFORE deleting rows so the content-addressed
  // blobs (fixture tree blob, compiled chunks, snapshots) can be removed as
  // well — otherwise each run orphans them in MinIO. All keys are namespaced
  // by FIXTURE_TREE_ID (dialogues/<id>__, chunks/<id>/, snapshots/<id>__),
  // so this only touches objects owned by this test.
  const treeUrls = await oltpPool.query<{ content_url: string | null }>(
    `SELECT content_url FROM dialogue_trees WHERE id = ANY($1::uuid[])`,
    [[FIXTURE_TREE_ID, NEW_ITEM_IDS.dialogue]],
  );
  const chunkUrls = await oltpPool.query<{ content_url: string | null }>(
    `SELECT content_url FROM dialogue_chunks WHERE tree_id = ANY($1::uuid[])`,
    [[FIXTURE_TREE_ID, NEW_ITEM_IDS.dialogue]],
  );
  await oltpPool.query(`DELETE FROM mysteries WHERE id = ANY($1::uuid[])`, [
    [MISSION_ID, BAD_MISSION_ID],
  ]);
  await oltpPool.query(`DELETE FROM scenes WHERE id = $1::uuid`, [LOCATION_ID]);
  // Fixture dialogue tree: chunks (incl. snapshots) reference the tree, so
  // delete chunks first.
  const treeIds = [FIXTURE_TREE_ID, NEW_ITEM_IDS.dialogue];
  await oltpPool.query(`DELETE FROM dialogue_chunks WHERE tree_id = ANY($1::uuid[])`, [treeIds]);
  await oltpPool.query(`DELETE FROM dialogue_trees WHERE id = ANY($1::uuid[])`, [treeIds]);
  const gigIds = [NEW_ITEM_IDS.gig, SECOND_GIG_ID];
  await oltpPool.query(`DELETE FROM gigs WHERE id = ANY($1::uuid[])`, [gigIds]);
  await oltpPool.query(`DELETE FROM planning.canon_revisions WHERE entity_id = ANY($1::uuid[])`, [gigIds]);
  await oltpPool.query(`DELETE FROM planning.admin_events WHERE plan_id = $1::uuid`, [APPROVED_PLAN_ID]);
  await oltpPool.query(`DELETE FROM planning.patches WHERE plan_id = $1::uuid`, [APPROVED_PLAN_ID]);
  await oltpPool.query(`DELETE FROM planning.plans WHERE id = $1::uuid`, [APPROVED_PLAN_ID]);
  await oltpPool.query(`DELETE FROM vault_items WHERE id = $1::uuid`, [NEW_ITEM_IDS.vault]);
  await oltpPool.query(`DELETE FROM shop_items WHERE id = $1::uuid`, [NEW_ITEM_IDS.shop_item]);
  await oltpPool.query(`DELETE FROM story_beats WHERE slug = $1`, [BEAT_SLUG]);
  // Scenes are deleted above, so the fixture district has no remaining dependents.
  await oltpPool.query(`DELETE FROM districts WHERE name = $1`, [DISTRICT_NAME]);
  await oltpPool.query(
    `DELETE FROM migration_log WHERE file_path LIKE '%m43_pipeline%'`,
  );
  // Best-effort blob cleanup: dedupe (content-addressing can repeat keys;
  // DeleteObject is idempotent anyway) and never fail the suite if MinIO is
  // unreachable during teardown.
  const urls = new Set(
    [...treeUrls.rows, ...chunkUrls.rows]
      .map((r) => r.content_url)
      .filter((u): u is string => typeof u === 'string' && u.length > 0),
  );
  await Promise.all(
    [...urls].map((url) =>
      deleteFromMinio(url).catch((err: any) =>
        console.warn(`[m43-pipeline] MinIO cleanup skipped for ${url}: ${err?.message ?? err}`),
      ),
    ),
  );
}

async function seedFixtureTree(): Promise<void> {
  // M32: the node map is externalized to the CDN; the tree row stores only
  // the content_url pointer (same pattern as compiler.test.ts).
  const treeContentUrl = await publishDialogueTree(FIXTURE_TREE_ID, JSON.stringify({ nodes: FIXTURE_NODES }));
  await oltpPool.query(
    `INSERT INTO dialogue_trees (id, name, start_node_id, content_url)
     VALUES ($1, 'M43 Pipeline Fixture Tree', 'start', $2)
     ON CONFLICT (id) DO UPDATE SET content_url = EXCLUDED.content_url, start_node_id = EXCLUDED.start_node_id, updated_at = NOW()`,
    [FIXTURE_TREE_ID, treeContentUrl],
  );
}

beforeAll(async () => {
  await clearDbState();
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm43-pipeline-'));
  // resolveContentDir() resolves ../content when cwd basename is 'server'.
  await fs.mkdir(path.join(tmpDir, 'server'), { recursive: true });
  contentDir = path.join(tmpDir, 'content');
  await seedFixtureTree();
});

afterAll(async () => {
  cwdSpy?.mockRestore();
  await clearDbState();
  await closeConnections();
  await fs.rm(tmpDir, { recursive: true, force: true });
}, 60000);

beforeEach(() => {
  // restoreMocks strips spies before each test — re-create the cwd redirect.
  cwdSpy = jest.spyOn(process, 'cwd').mockReturnValue(path.join(tmpDir, 'server'));
});

describe('plan → file write → migrateContent → verification (mission + location)', () => {
  test('solidifies a mission+location plan into linked canon rows', async () => {
    const plan = combinedPlan();

    // Scoped to the 1-tree fixture set: post-migration compile + snapshots
    // cost seconds, not the full ~59 canon trees.
    const result = await executePlan(plan, { dialogueTreeIds: [FIXTURE_TREE_ID] });
    expect(result.success).toBe(true);

    // Files written at the canonical per-folder paths.
    const files = await listFilesRecursive(contentDir);
    expect(files).toContain('missions/m43_pipeline_mission/mission_m43_pipeline_mission.yaml');
    expect(files).toContain('locations/m43_pipeline_location/location_m43_pipeline_location.yaml');

    // Migrated rows exist with correct links.
    const mystery = await oltpPool.query<{ id: string; title: string; status: string }>(
      'SELECT id, title, status FROM mysteries WHERE id = $1::uuid',
      [MISSION_ID],
    );
    expect(mystery.rows).toHaveLength(1);
    expect(mystery.rows[0].title).toBe('M43 Pipeline Mission');
    expect(mystery.rows[0].status).toBe('ACTIVE');

    const scene = await oltpPool.query<{ id: string; metadata: any; district_name: string | null }>(
      `SELECT s.id, s.metadata, d.name AS district_name
         FROM scenes s LEFT JOIN districts d ON d.id = s.district_id
        WHERE s.id = $1::uuid`,
      [LOCATION_ID],
    );
    expect(scene.rows).toHaveLength(1);
    // "correct links": the location resolves its district FK and carries the
    // location type marker through scene metadata.
    expect(scene.rows[0].district_name).toBe(DISTRICT_NAME);
    expect(scene.rows[0].metadata?.type).toBe('location');

    // Controlled dialogue scope: the fixture tree compiled (chunks written),
    // proving post-migration tasks ran on the scoped set.
    const fixtureChunks = await oltpPool.query(
      'SELECT chunk_key FROM dialogue_chunks WHERE tree_id = $1::uuid',
      [FIXTURE_TREE_ID],
    );
    expect(fixtureChunks.rows.length).toBeGreaterThanOrEqual(1);

    // Snapshot pre-resolution (M30): verify at least one __snapshot_% chunk
    // was created for the scoped tree. Read through oltpPool to match
    // SnapshotService's queryOLTP write path — queryContent routes through
    // contentPool (CONTENT_DATABASE_URL), which can point at a read replica
    // and miss freshly-written snapshots.
    const snapshotChunks = await oltpPool.query<{ chunk_key: string }>(
      `SELECT chunk_key FROM dialogue_chunks WHERE tree_id = $1::uuid AND chunk_key LIKE $2`,
      [FIXTURE_TREE_ID, '__snapshot\\_%'],
    );
    expect(snapshotChunks.rows.length).toBeGreaterThanOrEqual(1);

    // Lore stubs + verification report pass (read-only gate after migration).
    await generateLoreStubs(plan.items, contentDir);
    const report = await verifyPlanCrossReferences(plan, contentDir);
    expect(report.passed).toBe(true);
  }, 60000);

  test('re-running the same plan is idempotent (no ghost files, no duplicate rows)', async () => {
    const plan = combinedPlan();
    const filesBefore = await listFilesRecursive(contentDir);
    const mysteriesBefore = await oltpPool.query('SELECT COUNT(*)::int AS c FROM mysteries WHERE id = $1::uuid', [MISSION_ID]);
    const logBefore = await oltpPool.query<{ file_path: string }>(
      `SELECT file_path FROM migration_log WHERE file_path LIKE '%m43_pipeline%' ORDER BY file_path`,
    );

    const result = await executePlan(plan, { dialogueTreeIds: [FIXTURE_TREE_ID] });
    expect(result.success).toBe(true);

    // No ghost files: same file set, nothing appended or duplicated.
    const filesAfter = await listFilesRecursive(contentDir);
    expect(filesAfter).toEqual(filesBefore);

    // No duplicate rows.
    const mysteriesAfter = await oltpPool.query('SELECT COUNT(*)::int AS c FROM mysteries WHERE id = $1::uuid', [MISSION_ID]);
    expect(mysteriesAfter.rows[0].c).toBe(Math.max(mysteriesBefore.rows[0].c, 1));

    // migration_log still holds exactly one entry per plan file (checksum skip).
    const logAfter = await oltpPool.query<{ file_path: string }>(
      `SELECT file_path FROM migration_log WHERE file_path LIKE '%m43_pipeline%' ORDER BY file_path`,
    );
    expect(logAfter.rows.map((r) => r.file_path)).toEqual(logBefore.rows.map((r) => r.file_path));
  }, 60000);

  test('solidifies create items of the text-only types, with a placeholder where the art is missing', async () => {
    const fieldsByType: Record<keyof typeof NEW_ITEM_IDS, Record<string, unknown>> = {
      dialogue: { description: 'A chat', text: 'The ferry is late.' },
      gig: { description: 'Haul crates', time_block_cost: 4, credit_payout: 80 },
      vault: { description: 'A key', item_type: 'clue', thumbnail_url: null },
      shop_item: { description: 'A jacket', item_type: 'character_skin', price: 0, currency_type: 'credits' },
      story_beat: { description: 'They meet', metadata: { order: 987654 } },
    };
    const plan = {
      id: 'e4300000-0000-4000-8000-0000000000bf', description: 'M43 text-only types', status: 'approved', links: [],
      items: Object.entries(NEW_ITEM_IDS).map(([type, id]) => ({
        id, type, action: 'create', name: `M43 Pipeline ${type}`, slug: `m43_pipeline_${type}`,
        fields: fieldsByType[type as keyof typeof NEW_ITEM_IDS], assetNeeds: [], dependsOn: [],
      })),
    } as unknown as ContentPlan;

    const result = await executePlan(plan, { dialogueTreeIds: [NEW_ITEM_IDS.dialogue] });
    expect(result).toMatchObject({ success: true, validationErrors: [] });

    const row = async (sql: string, key: string) => (await oltpPool.query(sql, [key])).rows[0];
    expect(await row('SELECT title, time_block_cost, credit_payout FROM gigs WHERE id = $1', NEW_ITEM_IDS.gig))
      .toEqual({ title: 'M43 Pipeline gig', time_block_cost: 4, credit_payout: 80 });
    expect(await row('SELECT title, thumbnail_url, media_path FROM vault_items WHERE id = $1', NEW_ITEM_IDS.vault))
      .toEqual({ title: 'M43 Pipeline vault', thumbnail_url: '/placeholder.svg', media_path: '' });
    expect(await row('SELECT price, currency_type, asset_url FROM shop_items WHERE id = $1', NEW_ITEM_IDS.shop_item))
      .toEqual({ price: 0, currency_type: 'credits', asset_url: '/placeholder.svg' });
    expect(await row('SELECT label, "order" FROM story_beats WHERE slug = $1', BEAT_SLUG))
      .toEqual({ label: 'M43 Pipeline story_beat', order: 987654 });
    expect(await row('SELECT chunk_key FROM dialogue_chunks WHERE tree_id = $1 AND chunk_key = \'start\'', NEW_ITEM_IDS.dialogue))
      .toEqual({ chunk_key: 'start' });

    // Unchanged files are skipped, so the single-item file shape is recognised on the way back in.
    const again = await executePlan(plan, { dialogueTreeIds: [NEW_ITEM_IDS.dialogue] });
    expect(again.migrationResult).toMatchObject({ success: true, filesProcessed: 0 });
  }, 60000);

  test('approving a plan that both edits and creates publishes the edit too', async () => {
    const gig = (id: string, slug: string, over: object) => ({
      id, type: 'gig', action: 'create', name: `M43 Pipeline ${slug}`, slug: `m43_pipeline_${slug}`,
      fields: { description: 'Second job', time_block_cost: 4, credit_payout: 80 }, assetNeeds: [], dependsOn: [], ...over,
    });
    const plan = {
      id: APPROVED_PLAN_ID, description: 'M43 mixed plan', status: 'proposed', links: [],
      items: [
        gig(NEW_ITEM_IDS.gig, 'gig', { action: 'update', fields: { credit_payout: 95 } }),
        gig(SECOND_GIG_ID, 'gig_two', {}),
      ],
    };
    await oltpPool.query(
      `INSERT INTO planning.plans (id, description, plan_json, status) VALUES ($1, $2, $3, 'proposed')`,
      [APPROVED_PLAN_ID, plan.description, plan],
    );

    // Approval recompiles every dialogue in the DB; none of these plans has one, so skip that.
    const { migrateContent } = migration;
    jest.spyOn(migration, 'migrateContent').mockImplementation((dir, files, options) => migrateContent(dir, files, { ...options, dialogueTreeIds: [] }));
    await approveAndSolidifyPlan(APPROVED_PLAN_ID);
    await waitForSolidifyEnd(APPROVED_PLAN_ID);
    const approved = await oltpPool.query('SELECT status FROM planning.plans WHERE id = $1', [APPROVED_PLAN_ID]);
    expect(approved.rows).toEqual([{ status: 'verified' }]);

    const gigs = await oltpPool.query('SELECT credit_payout FROM gigs WHERE id = ANY($1::uuid[]) ORDER BY id', [
      [NEW_ITEM_IDS.gig, SECOND_GIG_ID],
    ]);
    expect(gigs.rows).toEqual([{ credit_payout: 95 }, { credit_payout: 80 }]);
  }, 60000);

  test('an invalid plan fails validation WITHOUT mutating canon', async () => {
    // Sentinel pre-existing canon that must remain untouched.
    const sentinel = await oltpPool.query<{ title: string }>(
      'SELECT title FROM mysteries WHERE id = $1::uuid',
      [MISSION_ID],
    );
    expect(sentinel.rows).toHaveLength(1); // left by the success tests above

    const badPlan = buildMissionTemplatePlan({
      name: 'M43 Bad Mission',
      slug: 'm43_pipeline_bad',
      // XSS payload must trip checkForXSS during validation.
      description: 'Steal data <script>alert(1)</script> from the terminal.',
    });
    badPlan.items[0].id = BAD_MISSION_ID;

    const result = await executePlan(badPlan);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.validationErrors)).toMatch(/XSS/i);

    // Rolled back off disk — no ghost files.
    await expect(
      fs.access(path.join(contentDir, 'missions', 'm43_pipeline_bad', 'mission_m43_pipeline_bad.yaml')),
    ).rejects.toThrow();

    // No canon mutation: no row for the rejected entity, sentinel unchanged.
    const badRow = await oltpPool.query('SELECT id FROM mysteries WHERE id = $1::uuid', [BAD_MISSION_ID]);
    expect(badRow.rows).toHaveLength(0);
    const sentinelAfter = await oltpPool.query<{ title: string }>(
      'SELECT title FROM mysteries WHERE id = $1::uuid',
      [MISSION_ID],
    );
    expect(sentinelAfter.rows[0].title).toBe(sentinel.rows[0].title);
  }, 60000);
});
