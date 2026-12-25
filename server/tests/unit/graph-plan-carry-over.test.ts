/**
 * A plan stored without the graph can later get graph deltas (chat, lore
 * regeneration). Approving or amending it then rebuilds `plan_json` from the
 * graph, which has no node type for gigs, vault items, shop items and beats.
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
const mockDelta = {
  id: 'e4400000-0000-4000-8000-000000000020', planId: PLAN_ID, nodeType: 'Character', nodeId: CHARACTER_ID, op: 'MODIFY',
  fields: { name: 'Mara', description: 'Edited in chat' }, createdAt: '2026-08-15T00:00:00.000Z',
};

jest.mock('@las-flores/infra', () => {
  const query = async (text: string, params: any[] = []) => {
    if (/UPDATE planning\.plans SET .*plan_json = /.test(text)) {
      mockWritten.push(params.find((p) => p?.items));
      return { rows: [{ xmin: '1', plan_json: mockStored, graph_revision: 1 }], rowCount: 1 };
    }
    if (/(FROM|UPDATE) planning\.plans/.test(text)) {
      return { rows: [{ status: 'proposed', description: 'd', plan_json: mockStored, xmin: '1', graph_revision: 1 }] };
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
  getDeltasForPlan: jest.fn(async () => [mockDelta]),
  getDeltaEdgesForPlan: jest.fn(async () => []),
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

const item = (type: keyof typeof ID, over: Record<string, unknown> = {}) => ({
  id: ID[type], type, action: 'create', name: `New ${type}`, slug: `new_${type}`, fields: { description: 'd' },
  assetNeeds: [], dependsOn: [], ...over,
});
const link = (fromItem: string, toItem: string) => ({ fromItem, toItem, field: 'x', action: 'set' });
const store = (items: unknown[], links: unknown[] = []) => {
  mockStored = { id: PLAN_ID, description: 'd', status: 'proposed', items, links };
};
// The graph's copy of this item gets a new id on every export.
const MARA = item('character', { action: 'update', name: 'Mara', slug: 'mara', entity_id: CHARACTER_ID });

const approve = () => approveAndSolidifyPlan(PLAN_ID);
const amend = () => new GraphIntakeService().amendPlanWithInstruction(PLAN_ID, 'Make Mara taller');

beforeEach(() => { mockWritten = []; });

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

describe('a kept item that needs an item the graph does not hold', () => {
  beforeEach(() => store([MARA, item('scene'), item('gig')], [link(ID.gig, ID.scene)]));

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
