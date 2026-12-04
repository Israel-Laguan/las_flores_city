import { describe, expect, test } from '@jest/globals';
import { PgPlanRepository } from './PgPlanRepository.js';

describe('PgPlanRepository', () => {
  test('createPlan inserts the plan then one row per delta, in a single tx, serialising payload', async () => {
    const calls: Array<[string, unknown[] | undefined]> = [];
    const q = async (text: string, params?: unknown[]) => { calls.push([text, params]); return { rows: [{ id: 'p1' }], rowCount: 1 }; };
    const repo = new PgPlanRepository((fn) => fn(q as never), q as never);
    const out = await repo.createPlan({
      title: 't', description: 'd', status: 'draft', createdBy: 'u',
      deltas: [
        { entity_type: 'flag', entity_slug: 'f', op: 'ADD', payload: { a: 1 }, position: 0 },
        { entity_type: 'scene_def', entity_slug: 's', op: 'ADD', payload: null, position: 1 },
      ],
    });
    expect(out).toEqual({ planId: 'p1' });
    expect(calls[0][1]).toEqual(['t', 'd', 'draft', 'u']);
    expect(calls).toHaveLength(3);
    expect(calls[1][1]).toEqual(['p1', 0, 'flag', 'f', 'ADD', '{"a":1}', null]);
    expect(calls[2][1]![5]).toBeNull();
  });

  test('getPlan returns undefined for a missing plan and maps rows otherwise', async () => {
    const none = new PgPlanRepository(undefined, (async () => ({ rows: [], rowCount: 0 })) as never);
    expect(await none.getPlan('x')).toBeUndefined();
    let n = 0;
    const repo = new PgPlanRepository(undefined, (async () =>
      n++ === 0
        ? { rows: [{ id: 'p1', title: 't', description: 'd', status: 'draft', created_at: new Date('2026-01-01T00:00:00Z') }], rowCount: 1 }
        : { rows: [{ position: 0, entity_type: 'flag', entity_slug: 'f', op: 'ADD', payload: { a: 1 }, base_hash: null }], rowCount: 1 }) as never);
    expect(await repo.getPlan('p1')).toEqual({
      planId: 'p1', title: 't', description: 'd', status: 'draft', createdAt: '2026-01-01T00:00:00.000Z',
      deltas: [{ entity_type: 'flag', entity_slug: 'f', op: 'ADD', payload: { a: 1 }, position: 0 }],
    });
  });
});
