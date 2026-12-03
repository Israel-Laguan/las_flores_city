import { TRUE, type PlanDelta } from '@las-flores/api-contracts';
import { checkTier1PlanShapes, TIER1_ISSUE_CODES } from './tier1-shape-checker.js';

describe('checkTier1PlanShapes (SC-603)', () => {
  const validScenePayload = {
    schema_version: 2,
    id: '00000000-0000-0000-0000-000000000010',
    slug: 'docks_drop',
    title: 'Dockside Drop',
    description: 'Night docks',
    location: '00000000-0000-0000-0000-000000000001',
    time: 'night',
    weather: null,
    items: [],
    dialogue_refs: [],
    role_slots: [],
    slot_lines: [],
    availability: TRUE,
    priority: 0,
  };

  it('passes valid multi-entity ADD deltas', () => {
    const deltas: PlanDelta[] = [
      {
        entity_type: 'flag',
        entity_slug: 'met_sofia',
        op: 'ADD',
        payload: { slug: 'met_sofia', meaning: 'Met Sofia', semantics: 'latching' },
        position: 0,
      },
      {
        entity_type: 'fact',
        entity_slug: 'drive_is_fake',
        op: 'ADD',
        payload: { fact_id: 'drive_is_fake', summary: 'Decoy drive' },
        position: 1,
      },
      {
        entity_type: 'scene_def',
        entity_slug: 'docks_drop',
        op: 'ADD',
        payload: validScenePayload,
        position: 2,
      },
    ];
    expect(checkTier1PlanShapes(deltas).valid).toBe(true);
  });

  it('flags duplicate delta keys and malformed entity payloads', () => {
    const deltas: PlanDelta[] = [
      {
        entity_type: 'flag',
        entity_slug: 'met_sofia',
        op: 'ADD',
        payload: { slug: 'met_sofia', meaning: '', semantics: 'bad' },
        position: 0,
      },
      {
        entity_type: 'flag',
        entity_slug: 'met_sofia',
        op: 'ADD',
        payload: { slug: 'met_sofia', meaning: 'Duplicate', semantics: 'latching' },
        position: 1,
      },
    ];
    const res = checkTier1PlanShapes(deltas);
    expect(res.valid).toBe(false);
    expect(res.issues.map((i) => i.code)).toEqual([
      TIER1_ISSUE_CODES.PLAN_FLAG_MEANING_MISSING,
      TIER1_ISSUE_CODES.PLAN_FLAG_SEMANTICS_INVALID,
      TIER1_ISSUE_CODES.PLAN_DELTA_DUPLICATE,
    ]);
  });

  it('validates personality_pool payloads and flags entity_slug vs payload slug mismatch', () => {
    const deltas: PlanDelta[] = [
      {
        entity_type: 'fact',
        entity_slug: 'secret_a',
        op: 'ADD',
        payload: { fact_id: 'secret_b', summary: 'Mismatch' },
        position: 0,
      },
      {
        entity_type: 'personality_pool',
        entity_slug: 'bad_pool',
        op: 'ADD',
        payload: { slug: 'bad_pool' },
        position: 1,
      },
    ];
    const res = checkTier1PlanShapes(deltas);
    expect(res.valid).toBe(false);
    expect(res.issues.some((i) => i.code === TIER1_ISSUE_CODES.PLAN_DELTA_SLUG_MISMATCH)).toBe(true);
    expect(res.issues.some((i) => i.code === 'POOL_FIELD_MISSING' && i.path.startsWith('deltas[1].payload'))).toBe(true);
  });
});
