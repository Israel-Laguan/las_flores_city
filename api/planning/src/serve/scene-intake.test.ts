import { describe, expect, test } from '@jest/globals';
import { TRUE, type PlanDelta } from '@las-flores/api-contracts';
import {
  createSceneIntakeHandler, getSceneIntakeHandler, listSceneIntakeHandler, parseProposal,
  type PlanRepository, type StoredPlan,
} from './scene-intake.js';

const lookup = { locations: async () => new Map(), characters: async () => new Set<string>() };

function memoryPlans() {
  const rows = new Map<string, StoredPlan>();
  const repo: PlanRepository = {
    createPlan: async (i) => {
      const planId = `00000000-0000-4000-8000-${String(rows.size + 1).padStart(12, '0')}`;
      rows.set(planId, { planId, title: i.title, description: i.description, status: i.status, createdAt: 'now', deltas: i.deltas as PlanDelta[] });
      return { planId };
    },
    getPlan: async (id) => rows.get(id),
    listPlans: async (n) => [...rows.values()].slice(0, n).map(({ planId, title, status, createdAt }) => ({ planId, title, status, createdAt })),
  };
  return { repo, rows };
}

describe('parseProposal', () => {
  test.each([
    [null, /JSON object/], [{ title: '', description: '', scene: {} }, /title/],
    [{ title: 't', description: 1, scene: {} }, /description/], [{ title: 't', description: '', scene: [] }, /scene/],
    [{ title: 't', description: '', scene: {}, flags: [1] }, /flags/],
  ])('rejects %j', (body, msg) => expect(parseProposal(body)).toMatch(msg as RegExp));
  test('accepts a minimal proposal', () => expect(typeof parseProposal({ title: 't', description: 'd', scene: { slug: 's' } })).toBe('object'));
});

const LOC = '00000000-0000-0000-0000-000000000001';
const validScene = {
  schema_version: 2, id: '00000000-0000-0000-0000-000000000010', slug: 'docks_drop', title: 'Dockside Drop', description: 'Night docks',
  location: LOC, time: 'night', weather: null, items: [], dialogue_refs: [], role_slots: [], slot_lines: [], availability: TRUE, priority: 0,
};

describe('scene intake handlers', () => {
  test('an unreachable dialogue node makes the review fail (reachability check is on)', async () => {
    const { repo } = memoryPlans();
    const known = { ...lookup, locations: async () => new Map([[LOC, { weather: 'clear' }]]) } as never;
    const dialogue = {
      schema_version: 1, slug: 'orphaned', title: 'Orphaned', start_node_id: 'a',
      nodes: {
        a: { id: 'a', type: 'narrator', text: 'hi', is_end: true },
        orphan: { id: 'orphan', type: 'narrator', text: 'never shown', is_end: true },
      },
    };
    const res = await createSceneIntakeHandler({ plans: repo, lookup: known })({
      actorId: 'a', body: { title: 't', description: 'd', scene: { ...validScene, dialogue_refs: ['orphaned'] }, dialogues: [dialogue] },
    });
    const data = (res.body as { data: { status: string; review: { ok: boolean; issues: Array<{ code: string }> } } }).data;
    expect(data.review.issues.some((i) => /UNREACHABLE|ORPHAN/i.test(i.code))).toBe(true);
    expect(data.status).toBe('draft');
  });

  test('a valid proposal is stored as proposed with a clean review and one scene_def delta', async () => {
    const { repo } = memoryPlans();
    const known = { ...lookup, locations: async () => new Map([[LOC, { weather: 'clear' }]]) } as never;
    const res = await createSceneIntakeHandler({ plans: repo, lookup: known })({ actorId: 'a', body: { title: 't', description: 'd', scene: validScene } });
    const data = (res.body as { data: { status: string; deltas: PlanDelta[]; review: { ok: boolean } } }).data;
    expect(data.review.ok).toBe(true);
    expect(data.status).toBe('proposed');
    expect(data.deltas.map((d) => d.entity_type)).toEqual(['scene_def']);
  });

  test('400 on a malformed body, nothing stored', async () => {
    const { repo, rows } = memoryPlans();
    const res = await createSceneIntakeHandler({ plans: repo, lookup })({ actorId: 'a', body: { title: 't' } });
    expect(res.status).toBe(400);
    expect(rows.size).toBe(0);
  });

  test('invalid content is stored as a draft with the review issues returned', async () => {
    const { repo, rows } = memoryPlans();
    const res = await createSceneIntakeHandler({ plans: repo, lookup })({ actorId: 'a', body: { title: 't', description: 'd', scene: { not: 'a scene' } } });
    expect(res.status).toBe(201);
    const data = (res.body as { data: { status: string; review: { ok: boolean; counts: { error: number } } } }).data;
    expect(data.status).toBe('draft');
    expect(data.review.ok).toBe(false);
    expect(data.review.counts.error).toBeGreaterThan(0);
    expect(rows.size).toBe(1);
  });

  test('get returns 400 for a bad id, 404 for a missing plan, and the plan with a fresh review', async () => {
    const { repo } = memoryPlans();
    const get = getSceneIntakeHandler({ plans: repo, lookup });
    expect((await get({ actorId: 'a', params: { planId: 'nope' } })).status).toBe(400);
    expect((await get({ actorId: 'a', params: { planId: '00000000-0000-4000-8000-000000000099' } })).status).toBe(404);
    const created = await createSceneIntakeHandler({ plans: repo, lookup })({ actorId: 'a', body: { title: 't', description: 'd', scene: {} } });
    const { planId } = (created.body as { data: { planId: string } }).data;
    const res = await get({ actorId: 'a', params: { planId } });
    expect(res.status).toBe(200);
    expect((res.body as { data: { deltas: unknown[]; review: unknown } }).data.deltas).toHaveLength(1);
  });

  test('list clamps the limit to 100 and defaults a bad one to 25', async () => {
    const seen: number[] = [];
    const repo = { ...memoryPlans().repo, listPlans: async (n: number) => { seen.push(n); return []; } };
    const list = listSceneIntakeHandler({ plans: repo });
    await list({ actorId: 'a', query: { limit: '9999' } });
    await list({ actorId: 'a', query: { limit: 'abc' } });
    await list({ actorId: 'a', query: { limit: '7' } });
    await list({ actorId: 'a' });
    expect(seen).toEqual([100, 25, 7, 25]);
  });
});
