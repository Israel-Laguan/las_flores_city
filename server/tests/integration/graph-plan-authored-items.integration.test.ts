/**
 * An author-written plan that gets graph changes, on a live Neo4j (skipped when off).
 *
 * The approval path is real, except that it skips recompiling unrelated dialogues: deltas go to Neo4j, approval rebuilds the
 * plan, and solidify writes the files and migrates them. The LLM is never called.
 *
 * Isolation per AGENTS.md: dedicated synthetic UUIDs, files in a temp content dir
 * through a process.cwd spy, cleanup in afterAll.
 */
import { describe, test, expect, beforeAll, afterAll, beforeEach, jest } from '@jest/globals';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { glob } from 'glob';
import { closeConnections, queryOLTP } from '@las-flores/infra';
import type { ContentPlan, GraphDelta } from '@las-flores/shared';
import { closeNeo4j, isNeo4jEnabled, runNeo4jQuery, verifyNeo4j } from '../../src/services/Neo4jClient.js';
import { getDeltasForPlan } from '../../src/services/GraphDeltaService.js';
import { runGraphResyncNow } from '../../src/services/GraphResyncService.js';
import { graphIntakeService } from '../../src/services/GraphIntakeService.js';
import { chatService } from '../../src/services/ChatService.js';
import { waitForSolidifyEnd } from '../helpers/solidifyDone.js';
import * as migration from '../../src/content/migrate.js';
import { executePlan } from '../../src/services/StoryBuilderPlanOps.js';
import { approveAndSolidifyPlan } from '../../src/services/StoryBuilderOrchestrator.js';

const id = (n: string) => `e4500000-0000-4000-8000-0000000000${n}`;
const SETUP_PLAN = id('01');
const PLANS = { approve: id('02'), amend: id('03') };
const MARA = id('10');
const NICO = id('11');
const GIG = id('12');
const LEO = id('13');
const CHARACTERS = [MARA, NICO, LEO];

let live = false;
let tmpDir: string;

const item = (itemId: string, type: string, name: string, over: Record<string, unknown> = {}) => ({
  id: itemId, type, action: 'create', name, slug: name.toLowerCase().replace(/ /g, '_'),
  fields: { description: `About ${name}`, ...(type === 'character' && { metadata: { faction: 'Dockers', personality: 'calm' } }) }, assetNeeds: [], dependsOn: [], ...over,
});
const authored = () => [
  // The author edits Mara's title; chat will edit her description.
  item(id('20'), 'character', 'E45 Mara', { action: 'update', entity_id: MARA, fields: { title: 'Harbor boss' } }),
  item(NICO, 'character', 'E45 Nico'),
  item(GIG, 'gig', 'E45 Gig', { fields: { description: 'Haul crates', time_block_cost: 4, credit_payout: 80 } }),
];
const delta = (planId: string, over: Partial<GraphDelta>) => ({
  id: id('30'), planId, nodeType: 'Character', nodeId: MARA, op: 'MODIFY',
  fields: { name: 'E45 Mara', description: 'Edited in chat' }, createdAt: new Date().toISOString(), ...over,
}) as GraphDelta;
const addLeo = (planId: string) => delta(planId, {
  id: id('31'), nodeId: LEO, op: 'ADD', fields: { name: 'E45 Leo', slug: 'e45_leo', description: 'A rival' },
});

async function storePlan(planId: string): Promise<void> {
  const plan = { id: planId, description: 'E45 author plan', status: 'proposed', items: authored(), links: [] };
  await queryOLTP(
    `INSERT INTO planning.plans (id, description, plan_json, status) VALUES ($1, $2, $3, 'proposed')`,
    [planId, plan.description, plan],
  );
}
async function loadPlan(planId: string): Promise<{ status: string; plan: ContentPlan; report: unknown }> {
  const { rows } = await queryOLTP<{ status: string; plan_json: ContentPlan; verification_report: unknown }>(
    'SELECT status, plan_json, verification_report FROM planning.plans WHERE id = $1', [planId],
  );
  return { status: rows[0].status, plan: rows[0].plan_json, report: rows[0].verification_report };
}
const names = (plan: ContentPlan | null) => plan?.items.map((i) => i.name).sort();

async function cleanUp(): Promise<void> {
  const plans = Object.values(PLANS);
  await queryOLTP('DELETE FROM planning.admin_events WHERE plan_id = ANY($1::uuid[])', [plans]);
  await queryOLTP('DELETE FROM planning.canon_revisions WHERE entity_id = ANY($1::uuid[])', [[...CHARACTERS, GIG]]);
  await queryOLTP('DELETE FROM planning.patches WHERE plan_id = ANY($1::uuid[])', [plans]);
  await queryOLTP('DELETE FROM entity_aliases WHERE entity_id = ANY($1::uuid[])', [CHARACTERS]);
  await queryOLTP('DELETE FROM planning.plans WHERE id = ANY($1::uuid[])', [plans]);
  await queryOLTP('DELETE FROM characters WHERE id = ANY($1::uuid[])', [CHARACTERS]);
  await queryOLTP('DELETE FROM gigs WHERE id = $1', [GIG]);
  await queryOLTP(`DELETE FROM migration_log WHERE file_path LIKE '%e45_%'`);
  await runNeo4jQuery('MATCH (n) WHERE n.nodeId IN $ids OR n.planId IN $plans DETACH DELETE n', {
    ids: CHARACTERS, plans,
  });
}

// The graph sync prunes what it cannot find, so it needs every real location and alias.
async function copyRealGraphSource(): Promise<void> {
  const repo = path.resolve(__dirname, '../../..');
  for (const file of await glob('content/districts/*/locations/*/*.yaml', { cwd: repo })) {
    await fs.cp(path.join(repo, file), path.join(tmpDir, file));
  }
  await fs.cp(path.join(repo, 'server/src/data'), path.join(tmpDir, 'src/data'), { recursive: true });
}

beforeAll(async () => {
  live = isNeo4jEnabled() && (await verifyNeo4j());
  if (!live) return;
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'graph-authored-'));
  await cleanUp();
});

beforeEach(async () => {
  if (!live) return;
  jest.spyOn(process, 'cwd').mockReturnValue(tmpDir);
});

afterAll(async () => {
  try {
    if (live) {
      await cleanUp();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  } finally {
    await closeNeo4j();
    await closeConnections();
  }
});

describe('an author-written plan with graph changes (Neo4j-backed, optional)', () => {
  test('approval publishes the author\'s items and the kept change, not the discarded one', async () => {
    if (!live) return;
    // Mara already exists in the game.
    const setup = { id: SETUP_PLAN, description: 'd', status: 'approved', links: [], items: [item(MARA, 'character', 'E45 Mara')] };
    expect(await executePlan(setup as unknown as ContentPlan, { dialogueTreeIds: [] })).toMatchObject({ success: true, validationErrors: [] });
    // Only now: migrating the locations with Mara would leave their districts in the DB.
    await copyRealGraphSource();
    await runGraphResyncNow();

    const planId = PLANS.approve;
    await storePlan(planId);
    expect(await chatService.applyDeltas(planId, [delta(planId, {}), addLeo(planId)])).toMatchObject({ appliedCount: 2, diagnostics: [] });
    expect(names(await graphIntakeService.synthesizeLegacyPlan(planId))).toEqual(['E45 Gig', 'E45 Leo', 'E45 Mara', 'E45 Nico']);
    await chatService.discardDelta(planId, 'Character', LEO);

    // Approval recompiles every dialogue in the DB; none of these plans has one, so skip that.
    const { migrateContent } = migration;
    jest.spyOn(migration, 'migrateContent').mockImplementation((dir, files, options) => migrateContent(dir, files, { ...options, dialogueTreeIds: [] }));
    await approveAndSolidifyPlan(planId);
    await waitForSolidifyEnd(planId);
    const state = await loadPlan(planId);
    expect({ status: state.status, report: state.status === 'verified' ? null : state.report }).toEqual({ status: 'verified', report: null });
    expect(names(state.plan)).toEqual(['E45 Gig', 'E45 Mara', 'E45 Nico']);

    const { rows } = await queryOLTP('SELECT id, title, description FROM characters WHERE id = ANY($1::uuid[]) ORDER BY id', [CHARACTERS]);
    expect(rows).toEqual([
      { id: MARA, title: 'Harbor boss', description: 'Edited in chat' },
      expect.objectContaining({ id: NICO, description: 'About E45 Nico' }),
    ]);
    expect((await queryOLTP('SELECT title FROM gigs WHERE id = $1', [GIG])).rows).toEqual([{ title: 'E45 Gig' }]);
  }, 60000);

  test('amending, then discarding every change, gives the author\'s plan back', async () => {
    if (!live) return;
    const planId = PLANS.amend;
    await storePlan(planId);
    jest.spyOn(chatService, 'propose').mockResolvedValue({ reply: '', deltas: [delta(planId, {}), addLeo(planId)], deltaEdges: [], usage: null });
    await graphIntakeService.amendPlanWithInstruction(planId, 'Add a rival for Mara');
    expect(names((await loadPlan(planId)).plan)).toEqual(['E45 Gig', 'E45 Leo', 'E45 Mara', 'E45 Nico']);

    await chatService.discardDelta(planId, 'Character', LEO);
    await chatService.discardDelta(planId, 'Character', MARA);
    expect(await getDeltasForPlan(planId)).toEqual([]);
    expect((await loadPlan(planId)).plan.items).toEqual(authored());
  }, 60000);
});
