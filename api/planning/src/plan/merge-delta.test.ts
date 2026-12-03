import type { PlanDelta } from '@las-flores/api-contracts';
import { applyModifyPatch, applyPlanDeltas, deltaKey } from './merge-delta.js';

describe('merge-delta (SC-S3 / SC-702)', () => {
  it('merges array fields via $add and $remove while preserving authoring order', () => {
    const base = {
      slug: 'alley',
      items: [{ id: 'lamp' }, { id: 'desk' }],
      fact_refs: ['f1', 'f2'],
      title: 'Old',
    };
    const merged = applyModifyPatch(base, {
      items: { $add: [{ id: 'safe' }], $remove: [{ id: 'desk' }] },
      fact_refs: { $add: ['f3', 'f1'], $remove: ['f2'] },
      title: 'New',
    });

    expect(merged).toEqual({
      slug: 'alley',
      items: [{ id: 'lamp' }, { id: 'safe' }],
      fact_refs: ['f1', 'f3'],
      title: 'New',
    });

    // $add on an absent base field initializes a clean array instead of leaking {$add}
    expect(applyModifyPatch({ slug: 'alley' }, { fact_refs: { $add: ['f1'] } })).toEqual({
      slug: 'alley',
      fact_refs: ['f1'],
    });

    // SlotLine composite identity (slot_id + line_id) keeps distinct lines in the same slot
    expect(
      applyModifyPatch(
        { slot_lines: [{ slot_id: 'lead', line_id: 'l1' }, { slot_id: 'lead', line_id: 'l2' }] },
        { slot_lines: { $add: [{ slot_id: 'lead', line_id: 'l3' }], $remove: [{ slot_id: 'lead', line_id: 'l1' }] } },
      ),
    ).toEqual({
      slot_lines: [{ slot_id: 'lead', line_id: 'l2' }, { slot_id: 'lead', line_id: 'l3' }],
    });

    // Array patch on a non-array field throws instead of leaking the directive object
    expect(() => applyModifyPatch({ title: 'Old' }, { title: { $add: ['x'] } })).toThrow(
      "Cannot apply array patch to non-array field 'title'",
    );
  });

  it('builds an overlay view from ADD, MODIFY, and DELETE deltas without mutating canon', () => {
    const canon = new Map<string, Record<string, unknown>>([
      [deltaKey('scene_def', 'alley'), { slug: 'alley', items: ['lamp'] }],
      [deltaKey('flag', 'stale_flag'), { slug: 'stale_flag' }],
    ]);
    const deltas: PlanDelta[] = [
      { entity_type: 'flag', entity_slug: 'stale_flag', op: 'DELETE', payload: null, position: 2 },
      { entity_type: 'scene_def', entity_slug: 'alley', op: 'MODIFY', payload: { items: { $add: ['safe'] } }, position: 1 },
      { entity_type: 'fact', entity_slug: 'secret_a', op: 'ADD', payload: { fact_id: 'secret_a', summary: 'S' }, position: 0 },
    ];

    const view = applyPlanDeltas(canon, deltas);
    expect(view.get(deltaKey('scene_def', 'alley'))).toEqual({ slug: 'alley', items: ['lamp', 'safe'] });
    expect(view.has(deltaKey('flag', 'stale_flag'))).toBe(false);
    expect(view.get(deltaKey('fact', 'secret_a'))).toEqual({ fact_id: 'secret_a', summary: 'S' });
    expect(canon.has(deltaKey('flag', 'stale_flag'))).toBe(true);
    expect(canon.get(deltaKey('scene_def', 'alley'))).toEqual({ slug: 'alley', items: ['lamp'] });

    expect(() =>
      applyPlanDeltas(canon, [{ entity_type: 'scene_def', entity_slug: 'missing', op: 'MODIFY', payload: { title: 'X' }, position: 0 }]),
    ).toThrow("Cannot MODIFY missing entity 'scene_def:missing'");
  });
});
