/**
 * A plan stored without the graph can later get graph deltas (chat, lore
 * regeneration). Approving or amending it then rebuilds `plan_json` from those
 * deltas, which know nothing about the author's other items.
 *
 * Runs the real approve, amend and export code; only Neo4j, Postgres and the LLM are stubbed.
 * Collision-avoidance: dedicated synthetic UUIDs (see AGENTS.md).
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { ContentPlan } from '@las-flores/shared';

const PLAN_ID = 'e4400000-0000-4000-8000-000000000001';
const REVISION = 'e4400000-0000-4000-8000-000000000002';
const CHARACTER_ID = 'e4400000-0000-4000-8000-000000000003';
const ID = {
  character: 'e4400000-0000-4000-8000-000000000010',
  scene: 'e4400000-0000-4000-8000-000000000011',
  gig: 'e4400000-0000-4000-8000-000000000012',
  vault: 'e4400000-0000-4000-8000-000000000013',
  shop_item: 'e4400000-0000-4000-8000-000000000014',
  story_beat: 'e4400000-0000-4000-8000-000000000015',
} as const;

let mockStored: any;
let mockWritten: any[] = [];
let mockDeltas: any[] = [];
let mockGraphDown = false;
let mockStatus = 'proposed';
const mockDelta = {
  id: 'e4400000-0000-4000-8000-000000000020', planId: PLAN_ID, nodeType: 'Character', nodeId: CHARACTER_ID, op: 'MODIFY',
  fields: { name: 'Mara', description: 'Edited in chat' }, createdAt: '2026-08-15T00:00:00.000Z',
};

jest.mock('@las-flores/infra', () => {
  const query = async (text: string, params: any[] = []) => {
    if (/UPDATE planning\.plans\s+SET .*plan_json = /.test(text)) {
      mockWritten.push(params.find((p) => p?.items));
      return { rows: [{ xmin: '1', plan_json: mockStored, graph_revision: 1 }], rowCount: 1 };
    }
    if (/(FROM|UPDATE) planning\.plans/.test(text)) {
      return { rows: [{ status: mockStatus, description: 'd', plan_json: mockStored, xmin: '1', graph_revision: 1 }] };
    }
    if (text.includes('FROM characters')) return { rows: [{ id: CHARACTER_ID, name: 'Mara', slug: 'mara' }] };
    return { rows: [] };
  };
  return {
    queryOLTP: jest.fn(query),
    queryContent: jest.fn(query),
    queryOLAP: jest.fn(async () => ({ rows: [] })),
    withOLTPTransaction: jest.fn(async (cb: any) => cb({ query })),
    getCache: jest.fn(async () => null),
    setCache: jest.fn(async () => true),
    casSetCache: jest.fn(async () => 1),
    deleteCache: jest.fn(async () => true),
    invalidatePattern: jest.fn(async () => true),
  };
});
jest.mock('../../src/services/Neo4jClient.js', () => ({
  isNeo4jEnabled: jest.fn(() => true),
  runNeo4jQuery: jest.fn(async () => []),
  runNeo4jTransaction: jest.fn(async () => undefined),
}));
jest.mock('../../src/services/GraphDeltaService.js', () => ({
  ...(jest.requireActual('../../src/services/GraphDeltaService.js') as object),
  getDeltasForPlan: jest.fn(async () => mockDeltas),
  getDeltaEdgesForPlan: jest.fn(async () => []),
  removeDelta: jest.fn(async (_plan: string, nodeType: string, nodeId: string) => {
    if (mockGraphDown) throw new Error('graph down');
    mockDeltas = mockDeltas.filter((d) => d.nodeType !== nodeType || d.nodeId !== nodeId);
  }),
  buildPlanRevisionFromDeltasAndEdges: jest.fn(() => REVISION),
  getPlanDeltaRevisionWithEdges: jest.fn(async () => REVISION),
}));
jest.mock('../../src/services/GraphMerger.js', () => ({
  buildMergedRevision: jest.fn(async () => ({ planId: PLAN_ID, nodes: [], edges: [], deltaEdges: [] })),
  detectGraphDrift: jest.fn(async () => ({ inSync: true })),
}));
jest.mock('../../src/services/StoryBuilderSolidify.js', () => ({ runSolidify: jest.fn(async () => undefined) }));
jest.mock('../../src/services/JobRunService.js', () => ({ startJobRun: jest.fn(async () => ({ id: 'run' })) }));
jest.mock('../../src/services/AdminEventEmitter.js', () => ({ emitAdminEvent: jest.fn() }));
jest.mock('../../src/services/ChatService.js', () => ({
  chatService: {
    propose: jest.fn(async () => ({ reply: '', deltas: [mockDelta], deltaEdges: [], usage: null })),
    applyDeltas: jest.fn(async () => ({ appliedCount: 1, appliedEdgeCount: 0, diagnostics: [], mergedView: {} })),
  },
}));

import { approveAndSolidifyPlan } from '../../src/services/StoryBuilderOrchestrator.js';
import { GraphIntakeService } from '../../src/services/GraphIntakeService.js';
import { savePlan } from '../../src/services/PlanSaveService.js';

const item = (type: keyof typeof ID, over: Record<string, unknown> = {}) => ({
  id: ID[type], type, action: 'create', name: `New ${type}`, slug: `new_${type}`, fields: { description: 'd' },
  assetNeeds: [], dependsOn: [], ...over,
});
const link = (fromItem: string, toItem: string) => ({ fromItem, toItem, field: 'x', action: 'set' });
const store = (items: unknown[], links: unknown[] = [], _meta?: unknown) => {
  mockStored = { id: PLAN_ID, description: 'd', status: 'proposed', items, links, _meta };
};
// The graph's copy of this item gets a new id on every export.
const MARA = item('character', { action: 'update', name: 'Mara', slug: 'mara', entity_id: CHARACTER_ID });

const approve = () => approveAndSolidifyPlan(PLAN_ID);
const amend = () => new GraphIntakeService().amendPlanWithInstruction(PLAN_ID, 'Make Mara taller');

const discard = (delta: any) => {
  const { ChatService } = jest.requireActual('../../src/services/ChatService.js') as typeof import('../../src/services/ChatService.js');
  return new ChatService().discardDelta(PLAN_ID, delta.nodeType, delta.nodeId);
};
const types = (plan: any) => plan.items.map((i: any) => i.type);
// How graph intake marks the snapshots it writes.
const GRAPH_BUILT = { scaffolded_at: '2026-08-15T00:00:00.000Z' };
const LEO = {
  ...mockDelta, id: 'e4400000-0000-4000-8000-000000000021', nodeId: 'e4400000-0000-4000-8000-000000000004', op: 'ADD',
  fields: { name: 'Leo', slug: 'leo' },
};

beforeEach(() => { mockWritten = []; mockDeltas = [mockDelta]; mockGraphDown = false; mockStatus = 'proposed'; });

describe.each([['approving', approve], ['amending', amend]])('%s a plan that has graph deltas', (_name, run) => {
  it('keeps the items the graph has no node type for, with their links and dependencies', async () => {
    store(
      [
        MARA,
        item('gig', { dependsOn: [ID.character, ID.vault] }), item('vault'), item('shop_item'), item('story_beat'),
      ],
      [link(ID.gig, ID.character), link(ID.character, ID.vault), link(ID.gig, ID.vault)],
    );
    await run();

    const plan = mockWritten[0] as ContentPlan;
    expect(plan.items.map((i) => i.type)).toEqual(['character', 'gig', 'vault', 'shop_item', 'story_beat']);
    const mara = plan.items[0];
    expect(mara.fields.description).toBe('Edited in chat');
    expect(plan.items[1]).toEqual({ ...mockStored.items[1], dependsOn: [mara.id, ID.vault] });
    expect(plan.links).toEqual([link(ID.gig, mara.id), link(mara.id, ID.vault), link(ID.gig, ID.vault)]);
  });
});

describe.each([['approving', approve], ['amending', amend]])('%s a plan the author wrote', (_name, run) => {
  it('keeps characters and scenes that have no graph delta', async () => {
    store([MARA, item('scene'), item('character', { id: ID.gig })], [link(ID.scene, ID.gig)]);
    await run();
    expect(types(mockWritten[0])).toEqual(['character', 'scene', 'character']);
    expect(mockWritten[0].links).toEqual([link(ID.scene, ID.gig)]);
  });

  it('applies a delta on top of the author\'s own edits to that item', async () => {
    const assetNeeds = [{ promptType: 'portrait', targetField: 'asset_paths.portrait', status: 'pending' }];
    store([{ ...MARA, fields: { title: 'Boss', description: 'old', metadata: { age: 40 } }, assetNeeds, dependsOn: [ID.scene] }, item('scene')]);
    mockDeltas = [{ ...mockDelta, fields: { ...mockDelta.fields, metadata: { mood: 'calm' } } }];
    await run();
    expect(mockWritten[0].items[0]).toMatchObject({
      fields: { title: 'Boss', description: 'Edited in chat', metadata: { age: 40, mood: 'calm' } }, assetNeeds, dependsOn: [ID.scene],
    });
  });
});

describe('graph changes the author discards', () => {
  it('stay discarded in a plan the graph built', async () => {
    store([MARA, item('scene')], [], GRAPH_BUILT);
    await approve();
    expect(types(mockWritten[0])).toEqual(['character']);
  });

  it('stay discarded in a plan the author wrote and then amended', async () => {
    store([MARA, item('scene')]);
    mockDeltas = [mockDelta, LEO];
    await amend();
    expect(mockWritten[0].items.map((i: any) => i.name)).toEqual(['Mara', 'Leo', 'New scene']);

    // The edit to Mara is discarded; Leo remains.
    mockStored = mockWritten[0];
    mockDeltas = [LEO];
    await approve();
    const [leo, ...authored] = mockWritten[1].items;
    expect(leo.name).toBe('Leo');
    expect(authored).toEqual([MARA, item('scene')]);

    // Discarding Leo instead removes only Leo.
    mockStored = mockWritten[0];
    mockDeltas = [mockDelta];
    await approve();
    expect(mockWritten[2].items.map((i: any) => i.name)).toEqual(['Mara', 'New scene']);
  });

  it('keeps the draft picked for an author\'s item when a failed plan is approved again', async () => {
    store([MARA, item('scene')]);
    await approve();
    const failed = mockWritten[0];
    failed.items[1].fields.asset_paths = { background: 'picked.png' };
    mockStored = failed;
    await approve();
    expect(mockWritten[1].items[1].fields.asset_paths).toEqual({ background: 'picked.png' });
  });
});

describe('discarding the last graph change', () => {
  const names = (plan: any) => plan.items.map((i: any) => i.name);

  it('leaves the author\'s items as they were', async () => {
    store([MARA, item('scene')], [link(ID.scene, ID.character)]);
    const original = mockStored;
    mockDeltas = [mockDelta, LEO];
    await amend();
    mockStored = mockWritten[0];
    mockWritten = [];

    await discard(LEO);
    expect(mockWritten).toEqual([]); // approval still rebuilds the plan from what is left
    await discard(mockDelta);
    expect(mockWritten[0]).toMatchObject({ items: original.items, links: original.links, status: 'proposed' });
    expect(mockDeltas).toEqual([]);
  });

  it('empties a plan the graph built, but keeps a gig and drops its link to a discarded scene', async () => {
    store([MARA, item('scene'), item('gig', { dependsOn: [ID.scene] })], [link(ID.gig, ID.scene)], GRAPH_BUILT);
    await discard(mockDelta);
    expect(mockWritten[0]).toMatchObject({ items: [item('gig')], links: [] });
  });

  it('needs a new approval when the plan had one', async () => {
    mockStatus = 'failed';
    store([MARA], [], GRAPH_BUILT);
    await discard(mockDelta);
    expect(mockWritten[0].status).toBe('proposed');
  });

  it('is refused while a run is using the plan', async () => {
    mockStatus = 'staging';
    store([MARA], [], GRAPH_BUILT);
    await expect(discard(mockDelta)).rejects.toMatchObject({ name: 'PlanStatusError' });
    expect(mockDeltas).toEqual([mockDelta]);
  });

  it('can be repeated when the graph fails', async () => {
    store([MARA, item('scene')]);
    mockGraphDown = true;
    await expect(discard(mockDelta)).rejects.toThrow('graph down');
    await approve();
    expect(names(mockWritten.at(-1))).toEqual(['Mara', 'New scene']);
  });

  it.each([
    ['the plan is already live', 'verified', GRAPH_BUILT, mockDelta],
    ['the change was only proposed, never applied', 'proposed', GRAPH_BUILT, LEO],
    ['the graph never rebuilt the plan', 'proposed', undefined, mockDelta],
  ])('leaves the stored plan alone when %s', async (_case, status, meta, delta) => {
    mockStatus = status;
    store([MARA], [], meta);
    await discard(delta);
    expect(mockWritten).toEqual([]);
  });
});

describe('the plan shown after a chat change', () => {
  it('includes the author\'s items', async () => {
    store([MARA, item('scene')]);
    expect(types(await new GraphIntakeService().synthesizeLegacyPlan(PLAN_ID))).toEqual(['character', 'scene']);
  });
});

describe('saving a plan the graph once rebuilt', () => {
  it('makes everything in it the author\'s', async () => {
    store([MARA], [], GRAPH_BUILT);
    const edited = { ...mockStored, items: [MARA, item('scene')] };
    await savePlan(PLAN_ID, { status: 'proposed', plan_json: mockStored, updated_at: 't' }, edited);
    mockStored = mockWritten[0];
    await approve();
    expect(types(mockWritten[1])).toEqual(['character', 'scene']);
  });
});

describe('a gig that needs a discarded scene', () => {
  beforeEach(() => store([MARA, item('scene'), item('gig')], [link(ID.gig, ID.scene)], GRAPH_BUILT));

  it('blocks approval and names both', async () => {
    await expect(approve()).rejects.toMatchObject({
      name: 'PlanStatusError', message: expect.stringMatching(/New gig.*New scene/),
    });
    expect(mockWritten).toEqual([]);
  });

  it('leaves the stored plan alone when amending', async () => {
    await amend();
    expect(mockWritten).toEqual([undefined]);
  });
});
