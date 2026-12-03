// api/contracts/src/gate/relationship-gate.test.ts
import { describe, expect, test } from '@jest/globals';
import { flag } from '../condition/expression.js';
import {
  GATE_ISSUE_CODES,
  evaluateRelationshipGate,
  relationshipGateFromJSON,
  relationshipGateToJSON,
  validateRelationshipGate,
  type RelationshipSnapshot,
} from './relationship-gate.js';

const baseRel = (overrides: Partial<RelationshipSnapshot> = {}): RelationshipSnapshot => ({
  trust: 10,
  familiarity: 20,
  alignment: 5,
  tension: 15,
  debt: 0,
  visibility: 30,
  status: 'acquaintance',
  posture: 'guarded',
  ...overrides,
});

describe('relationship-gate', () => {
  test('validates and round-trips a complete gate', () => {
    const raw = {
      posture: ['warm', 'guarded', 'warm'],
      status: ['acquaintance'],
      timeOfDay: ['sunset', 'night'],
      axes: { trust: { min: 5, max: 50 }, tension: { max: 30 } },
      when: flag('met_at_bar', true),
    };
    expect(validateRelationshipGate(raw)).toEqual({ valid: true, issues: [] });
    const parsed = relationshipGateFromJSON(raw);
    expect(relationshipGateToJSON(parsed)).toEqual({
      axes: { trust: { min: 5, max: 50 }, tension: { max: 30 } },
      posture: ['guarded', 'warm'],
      status: ['acquaintance'],
      timeOfDay: ['night', 'sunset'],
      when: { type: 'flag', flag: 'met_at_bar', expected: true },
    });
  });

  test('rejects invalid axis, inverted bounds, bad timeOfDay, and unknown keys', () => {
    const res = validateRelationshipGate({
      extra: 1,
      timeOfDay: ['midnight'],
      axes: { luck: { min: 1 }, trust: { min: 20, max: 10 } },
    });
    expect(res.valid).toBe(false);
    const codes = res.issues.map((i) => i.code);
    expect(codes).toContain(GATE_ISSUE_CODES.GATE_FIELD_UNKNOWN);
    expect(codes).toContain(GATE_ISSUE_CODES.GATE_TIME_INVALID);
    expect(codes).toContain(GATE_ISSUE_CODES.GATE_AXIS_UNKNOWN);
    expect(codes).toContain(GATE_ISSUE_CODES.GATE_AXIS_BOUND_INVALID);
  });

  test('evaluateRelationshipGate checks posture, status, timeOfDay, axes, and flags', () => {
    const gate = relationshipGateFromJSON({
      posture: ['guarded'],
      status: ['acquaintance'],
      timeOfDay: ['night'],
      axes: { trust: { min: 10, max: 20 }, tension: { max: 15 } },
      when: flag('met_at_bar', true),
    });
    const flags = new Set(['met_at_bar']);
    expect(evaluateRelationshipGate(gate, baseRel(), 'night', flags)).toBe(true);
    expect(evaluateRelationshipGate(gate, baseRel({ posture: null }), 'night', flags)).toBe(false);
    expect(evaluateRelationshipGate(gate, baseRel({ status: 'stranger' }), 'night', flags)).toBe(false);
    expect(evaluateRelationshipGate(gate, baseRel(), 'day', flags)).toBe(false);
    expect(evaluateRelationshipGate(gate, baseRel({ trust: 9 }), 'night', flags)).toBe(false);
    expect(evaluateRelationshipGate(gate, baseRel({ tension: 16 }), 'night', flags)).toBe(false);
    expect(evaluateRelationshipGate(gate, baseRel(), 'night', new Set())).toBe(false);
  });
});
