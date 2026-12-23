// api/contracts/src/gate/relationship-gate.ts
// #166: Pure predicate over relationship state, time of day, and world flags.
// Used by EventCard and Ending definitions. Pure data + pure functions; contracts is a leaf module.

import { evaluate, type FlagSet } from '../condition/evaluate.js';
import { fromJSON as conditionFromJSON, isConditionExpr, toJSON as conditionToJSON, type ConditionExpr } from '../condition/expression.js';
import { createValidationResult, issuePath, type ValidationIssue, type ValidationResult } from '../validation/issue.js';
import { TIME_OF_DAY_VARIANT_TAGS } from '../weather/weather-tag.js';

export const RELATIONSHIP_AXES = ['trust', 'familiarity', 'alignment', 'tension', 'debt', 'visibility'] as const;
export type RelationshipAxis = (typeof RELATIONSHIP_AXES)[number];

/** Canonical runtime bounds for each relationship axis. */
export const RELATIONSHIP_AXIS_RANGES: Record<RelationshipAxis, { readonly min: number; readonly max: number }> = {
  trust: { min: -100, max: 100 },
  familiarity: { min: 0, max: 100 },
  alignment: { min: -100, max: 100 },
  tension: { min: 0, max: 100 },
  debt: { min: 0, max: 100 },
  visibility: { min: 0, max: 100 },
};

/** Relationship values outside the six axes: how close the pair is, and today's mood. */
export const RELATIONSHIP_METERS = ['friendship', 'romance', 'bond', 'vibe'] as const;
export type RelationshipMeter = (typeof RELATIONSHIP_METERS)[number];
export const RELATIONSHIP_METER_RANGES: Record<RelationshipMeter, { readonly min: number; readonly max: number }> = {
  friendship: { min: 0, max: 100 },
  romance: { min: 0, max: 100 },
  bond: { min: 0, max: 100 },
  vibe: { min: -100, max: 100 },
};

export const GATE_TIME_OF_DAY = TIME_OF_DAY_VARIANT_TAGS;
export type GateTimeOfDay = (typeof GATE_TIME_OF_DAY)[number];

export interface AxisBound {
  min?: number;
  max?: number;
}

export interface RelationshipGate {
  posture?: string[];
  status?: string[];
  timeOfDay?: GateTimeOfDay[];
  axes?: Partial<Record<RelationshipAxis, AxisBound>>;
  meters?: Partial<Record<RelationshipMeter, AxisBound>>;
  /** Relationship flags; a missing flag counts as false. */
  flags?: Record<string, boolean>;
  when?: ConditionExpr;
}

/** Structural subset of runtime Relationship needed to evaluate a gate. */
export type RelationshipSnapshot = Record<RelationshipAxis, number> & {
  status: string;
  posture: string | null;
  /** Missing meters count as 0. */
  meters?: Partial<Record<RelationshipMeter, number>>;
  flags?: Record<string, unknown>;
};

export const GATE_JSON_KEYS = ['axes', 'flags', 'meters', 'posture', 'status', 'timeOfDay', 'when'] as const;

export const GATE_ISSUE_CODES = {
  GATE_NOT_OBJECT: 'GATE_NOT_OBJECT',
  GATE_FIELD_UNKNOWN: 'GATE_FIELD_UNKNOWN',
  GATE_FIELD_TYPE: 'GATE_FIELD_TYPE',
  GATE_STRING_EMPTY: 'GATE_STRING_EMPTY',
  GATE_TIME_INVALID: 'GATE_TIME_INVALID',
  GATE_AXIS_UNKNOWN: 'GATE_AXIS_UNKNOWN',
  GATE_AXIS_BOUND_INVALID: 'GATE_AXIS_BOUND_INVALID',
  GATE_WHEN_INVALID: 'GATE_WHEN_INVALID',
} as const;

export type GateIssueCode = (typeof GATE_ISSUE_CODES)[keyof typeof GATE_ISSUE_CODES];
export type GateIssue = ValidationIssue<GateIssueCode>;
export type GateValidationResult = ValidationResult<GateIssueCode>;

export class InvalidRelationshipGateError extends Error {
  constructor(readonly issues: GateIssue[]) {
    super(`invalid relationship gate: ${issues.map((i) => `${i.path || '<root>'}: ${i.message}`).join('; ')}`);
    this.name = 'InvalidRelationshipGateError';
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function checkStringArray(
  val: unknown,
  path: string,
  issues: GateIssue[],
): void {
  if (!Array.isArray(val)) {
    issues.push({ code: GATE_ISSUE_CODES.GATE_FIELD_TYPE, path, message: `'${path}' must be an array of strings`, severity: 'error' });
    return;
  }
  val.forEach((item, i) => {
    if (typeof item !== 'string' || item.trim() === '') {
      issues.push({
        code: GATE_ISSUE_CODES.GATE_STRING_EMPTY,
        path: issuePath(path, i),
        message: 'must be a non-empty string',
        severity: 'error',
      });
    }
  });
}

function checkBounds(raw: unknown, allowed: readonly string[], kind: 'axis' | 'meter', path: string, issues: GateIssue[]): void {
  if (!isPlainObject(raw)) {
    issues.push({ code: GATE_ISSUE_CODES.GATE_FIELD_TYPE, path: path, message: `'${kind === 'axis' ? 'axes' : 'meters'}' must be an object`, severity: 'error' });
  } else {
    for (const [axis, bound] of Object.entries(raw)) {
      const axisPath = issuePath(path, axis);
      if (!allowed.includes(axis)) {
        issues.push({ code: GATE_ISSUE_CODES.GATE_AXIS_UNKNOWN, path: axisPath, message: `unknown ${kind} '${axis}'`, severity: 'error' });
        continue;
      }
      if (!isPlainObject(bound)) {
        issues.push({ code: GATE_ISSUE_CODES.GATE_AXIS_BOUND_INVALID, path: axisPath, message: 'axis bound must be an object', severity: 'error' });
        continue;
      }
      for (const bk of Object.keys(bound)) {
        if (bk !== 'min' && bk !== 'max') {
          issues.push({
            code: GATE_ISSUE_CODES.GATE_FIELD_UNKNOWN,
            path: issuePath(axisPath, bk),
            message: `unknown axis bound key '${bk}'`,
            severity: 'error',
          });
        }
      }
      if (bound.min !== undefined && (typeof bound.min !== 'number' || !Number.isFinite(bound.min))) {
        issues.push({ code: GATE_ISSUE_CODES.GATE_AXIS_BOUND_INVALID, path: issuePath(axisPath, 'min'), message: 'min must be a finite number', severity: 'error' });
      }
      if (bound.max !== undefined && (typeof bound.max !== 'number' || !Number.isFinite(bound.max))) {
        issues.push({ code: GATE_ISSUE_CODES.GATE_AXIS_BOUND_INVALID, path: issuePath(axisPath, 'max'), message: 'max must be a finite number', severity: 'error' });
      }
      if (
        typeof bound.min === 'number' &&
        Number.isFinite(bound.min) &&
        typeof bound.max === 'number' &&
        Number.isFinite(bound.max) &&
        bound.min > bound.max
      ) {
        issues.push({
          code: GATE_ISSUE_CODES.GATE_AXIS_BOUND_INVALID,
          path: axisPath,
          message: `min (${bound.min}) cannot exceed max (${bound.max})`,
          severity: 'error',
        });
      }
    }
  }
}

/** Validates an untrusted value as a RelationshipGate, collecting all issues. */
export function checkRelationshipGate(input: unknown, basePath = ''): GateIssue[] {
  const issues: GateIssue[] = [];
  const p = (sub: string | number) => (basePath === '' ? String(sub) : issuePath(basePath, sub));

  if (!isPlainObject(input)) {
    issues.push({ code: GATE_ISSUE_CODES.GATE_NOT_OBJECT, path: basePath, message: 'gate must be a plain object', severity: 'error' });
    return issues;
  }

  for (const key of Object.keys(input)) {
    if (!(GATE_JSON_KEYS as readonly string[]).includes(key)) {
      issues.push({ code: GATE_ISSUE_CODES.GATE_FIELD_UNKNOWN, path: p(key), message: `unknown gate field '${key}'`, severity: 'error' });
    }
  }

  if (input.posture !== undefined) checkStringArray(input.posture, p('posture'), issues);
  if (input.status !== undefined) checkStringArray(input.status, p('status'), issues);

  if (input.timeOfDay !== undefined) {
    if (!Array.isArray(input.timeOfDay)) {
      issues.push({ code: GATE_ISSUE_CODES.GATE_FIELD_TYPE, path: p('timeOfDay'), message: `'timeOfDay' must be an array`, severity: 'error' });
    } else {
      input.timeOfDay.forEach((t, i) => {
        if (typeof t !== 'string' || !(GATE_TIME_OF_DAY as readonly string[]).includes(t)) {
          issues.push({
            code: GATE_ISSUE_CODES.GATE_TIME_INVALID,
            path: issuePath(p('timeOfDay'), i),
            message: `invalid timeOfDay '${String(t)}' (expected one of ${GATE_TIME_OF_DAY.join(', ')})`,
            severity: 'error',
          });
        }
      });
    }
  }

  if (input.axes !== undefined) checkBounds(input.axes, RELATIONSHIP_AXES, 'axis', p('axes'), issues);
  if (input.meters !== undefined) checkBounds(input.meters, RELATIONSHIP_METERS, 'meter', p('meters'), issues);
  if (input.flags !== undefined && !(isPlainObject(input.flags) && Object.values(input.flags).every((v) => typeof v === 'boolean'))) {
    issues.push({ code: GATE_ISSUE_CODES.GATE_FIELD_TYPE, path: p('flags'), message: `'flags' must map flag -> boolean`, severity: 'error' });
  }

  if (input.when !== undefined) {
    if (!isConditionExpr(input.when)) {
      try {
        conditionFromJSON(input.when);
      } catch (err) {
        issues.push({
          code: GATE_ISSUE_CODES.GATE_WHEN_INVALID,
          path: p('when'),
          message: err instanceof Error ? err.message : 'invalid condition expression',
          severity: 'error',
        });
      }
    }
  }

  return issues;
}

export function validateRelationshipGate(input: unknown): GateValidationResult {
  return createValidationResult(checkRelationshipGate(input));
}

export function relationshipGateFromJSON(input: unknown): RelationshipGate {
  const issues = checkRelationshipGate(input);
  if (issues.length > 0) throw new InvalidRelationshipGateError(issues);
  const raw = input as Record<string, unknown>;
  const out: RelationshipGate = {};
  if (raw.posture !== undefined) out.posture = [...(raw.posture as string[])];
  if (raw.status !== undefined) out.status = [...(raw.status as string[])];
  if (raw.timeOfDay !== undefined) out.timeOfDay = [...(raw.timeOfDay as GateTimeOfDay[])];
  if (raw.axes !== undefined) {
    const axes: Partial<Record<RelationshipAxis, AxisBound>> = {};
    for (const axis of RELATIONSHIP_AXES) {
      const b = (raw.axes as Record<string, unknown>)[axis] as Record<string, unknown> | undefined;
      if (b !== undefined) {
        const bound: AxisBound = {};
        if (typeof b.min === 'number') bound.min = b.min;
        if (typeof b.max === 'number') bound.max = b.max;
        axes[axis] = bound;
      }
    }
    out.axes = axes;
  }
  if (raw.meters !== undefined) out.meters = structuredClone(raw.meters) as RelationshipGate['meters'];
  if (raw.flags !== undefined) out.flags = { ...(raw.flags as Record<string, boolean>) };
  if (raw.when !== undefined) {
    out.when = isConditionExpr(raw.when) ? raw.when : conditionFromJSON(raw.when);
  }
  return out;
}

export function relationshipGateToJSON(gate: RelationshipGate): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (gate.axes !== undefined) {
    const axes: Record<string, unknown> = {};
    for (const axis of RELATIONSHIP_AXES) {
      const b = gate.axes[axis];
      if (b !== undefined) {
        const bound: Record<string, number> = {};
        if (b.min !== undefined) bound.min = b.min;
        if (b.max !== undefined) bound.max = b.max;
        axes[axis] = bound;
      }
    }
    out.axes = axes;
  }
  if (gate.flags !== undefined) out.flags = Object.fromEntries(Object.entries(gate.flags).sort(([a], [b]) => (a < b ? -1 : 1)));
  if (gate.meters !== undefined) {
    out.meters = Object.fromEntries(
      [...RELATIONSHIP_METERS].sort().flatMap((m) => {
        const b = gate.meters![m];
        return b === undefined ? [] : [[m, { ...(b.max !== undefined ? { max: b.max } : {}), ...(b.min !== undefined ? { min: b.min } : {}) }]];
      }),
    );
  }
  if (gate.posture !== undefined) out.posture = [...new Set(gate.posture)].sort();
  if (gate.status !== undefined) out.status = [...new Set(gate.status)].sort();
  if (gate.timeOfDay !== undefined) out.timeOfDay = [...new Set(gate.timeOfDay)].sort();
  if (gate.when !== undefined) out.when = conditionToJSON(gate.when);
  return out;
}

/** Pure evaluation of a RelationshipGate against a relationship snapshot, time of day, and world flags. */
export function evaluateRelationshipGate(
  gate: RelationshipGate,
  rel: RelationshipSnapshot,
  timeOfDay: GateTimeOfDay,
  flags: FlagSet,
): boolean {
  if (gate.posture !== undefined) {
    if (rel.posture === null || !gate.posture.includes(rel.posture)) return false;
  }
  if (gate.status !== undefined && !gate.status.includes(rel.status)) {
    return false;
  }
  if (gate.timeOfDay !== undefined && !gate.timeOfDay.includes(timeOfDay)) {
    return false;
  }
  if (gate.axes !== undefined) {
    for (const axis of RELATIONSHIP_AXES) {
      const bound = gate.axes[axis];
      if (!bound) continue;
      const val = rel[axis];
      if (bound.min !== undefined && val < bound.min) return false;
      if (bound.max !== undefined && val > bound.max) return false;
    }
  }
  for (const meter of RELATIONSHIP_METERS) {
    const bound = gate.meters?.[meter];
    if (!bound) continue;
    const val = rel.meters?.[meter] ?? 0;
    if (bound.min !== undefined && val < bound.min) return false;
    if (bound.max !== undefined && val > bound.max) return false;
  }
  for (const [flag, expected] of Object.entries(gate.flags ?? {})) {
    if ((rel.flags?.[flag] === true) !== expected) return false;
  }
  if (gate.when !== undefined && !evaluate(gate.when, flags)) {
    return false;
  }
  return true;
}
