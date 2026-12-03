import { validatePlanDeltaShape, PLAN_DELTA_ISSUE_CODES } from './plan-delta.js';

describe('validatePlanDeltaShape (SC-602)', () => {
  const validHash = 'a'.repeat(64);

  it('accepts valid ADD, MODIFY, and DELETE deltas', () => {
    expect(
      validatePlanDeltaShape({
        entity_type: 'scene_def',
        entity_slug: 'alley_meet',
        op: 'ADD',
        payload: { slug: 'alley_meet', title: 'Alley Meet' },
        position: 0,
      }).valid,
    ).toBe(true);

    expect(
      validatePlanDeltaShape({
        entity_type: 'scene_def',
        entity_slug: 'alley_meet',
        op: 'MODIFY',
        payload: { title: 'Updated' },
        base_hash: validHash,
        position: 1,
      }).valid,
    ).toBe(true);

    expect(
      validatePlanDeltaShape({
        entity_type: 'flag',
        entity_slug: 'old_flag',
        op: 'DELETE',
        payload: null,
        base_hash: validHash,
        position: 2,
      }).valid,
    ).toBe(true);
  });

  it('rejects invalid entity_type, slug, op/payload mismatch, base_hash, and position', () => {
    const nonObj = validatePlanDeltaShape('bad');
    expect(nonObj.issues.map((i) => i.code)).toEqual([PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_NOT_OBJECT]);

    const badFields = validatePlanDeltaShape({
      entity_type: 'unknown_type',
      entity_slug: '123-bad',
      op: 'MODIFY',
      payload: {},
      base_hash: 'XYZ',
      position: -1,
    });
    expect(badFields.valid).toBe(false);
    expect(badFields.issues.map((i) => i.code)).toEqual([
      PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_ENTITY_TYPE_INVALID,
      PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_SLUG_INVALID,
      PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_PAYLOAD_INVALID,
      PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_BASE_HASH_INVALID,
      PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_POSITION_INVALID,
    ]);

    const badDelete = validatePlanDeltaShape({
      entity_type: 'fact',
      entity_slug: 'secret_a',
      op: 'DELETE',
      payload: { unexpected: true },
      position: 0,
    });
    expect(badDelete.issues[0]?.code).toBe(PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_PAYLOAD_INVALID);

    const badOpAndUndefinedDelete = validatePlanDeltaShape({
      entity_type: 'fact',
      entity_slug: 'secret_a',
      op: 'UPSERT',
      payload: null,
      position: 0,
    });
    expect(badOpAndUndefinedDelete.issues.map((i) => i.code)).toEqual([
      PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_OP_INVALID,
    ]);

    const missingDeletePayload = validatePlanDeltaShape({
      entity_type: 'fact',
      entity_slug: 'secret_a',
      op: 'DELETE',
      position: 0,
    });
    expect(missingDeletePayload.issues[0]?.code).toBe(PLAN_DELTA_ISSUE_CODES.PLAN_DELTA_PAYLOAD_INVALID);
  });
});
