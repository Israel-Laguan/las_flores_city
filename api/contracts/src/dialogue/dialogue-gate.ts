// SC-901: non-flag gates on a dialogue or a choice (flags stay in `condition`). One gate matches when ALL of its
// parts match; `requires` needs every gate to match, `hidden_if` hides on any match.
import {
  checkRelationshipGate,
  evaluateRelationshipGate,
  type AxisBound,
  type RelationshipGate,
  type RelationshipSnapshot,
} from '../gate/relationship-gate.js';
import { evaluate, type FlagSet } from '../condition/evaluate.js';
import type { ConditionExpr } from '../condition/expression.js';
import { isValidSlug } from '../scene/slug.js';
import type { ValidationIssue } from '../validation/issue.js';

export interface DialogueGate {
  /** Every key must equal the player's value. */
  state?: Record<string, string>;
  /** Inclusive bounds; a missing stat counts as 0. */
  stats?: Record<string, AxisBound>;
  relationship?: {
    character: string;
    gate: RelationshipGate;
    /** With no relationship yet: false/absent = never matches, true = compare against a stranger (all zero). */
    assume_stranger?: boolean;
  };
}

export interface Gated {
  condition?: ConditionExpr;
  requires?: DialogueGate[];
  hidden_if?: DialogueGate[];
}

/** Game-wide values the gates read. */
export interface DialogueGateContext {
  state: Readonly<Record<string, string>>;
  stats: Readonly<Record<string, number>>;
  relationships: ReadonlyMap<string, RelationshipSnapshot>;
}

export const EMPTY_GATE_CONTEXT: DialogueGateContext = { state: {}, stats: {}, relationships: new Map() };

const STRANGER: RelationshipSnapshot = {
  trust: 0, familiarity: 0, alignment: 0, tension: 0, debt: 0, visibility: 0, status: 'STRANGER', posture: 'DISTANT',
};

function gateMatches(gate: DialogueGate, ctx: DialogueGateContext): boolean {
  for (const [k, v] of Object.entries(gate.state ?? {})) {
    if (!Object.hasOwn(ctx.state, k) || ctx.state[k] !== v) return false;
  }
  for (const [k, { min, max }] of Object.entries(gate.stats ?? {})) {
    const actual = Object.hasOwn(ctx.stats, k) ? ctx.stats[k] : 0;
    if ((min !== undefined && actual < min) || (max !== undefined && actual > max)) return false;
  }
  if (gate.relationship) {
    const { character, gate: relGate, assume_stranger } = gate.relationship;
    const rel = ctx.relationships.get(character) ?? (assume_stranger ? STRANGER : undefined);
    // Time of day and flags are rejected inside dialogue gates by checkDialogueGate, so these arguments are unused.
    if (!rel || !evaluateRelationshipGate(relGate, rel, 'day', new Set())) return false;
  }
  return true;
}

/** Whether a choice (or a whole dialogue) is open to the player. */
export function isOpen(gated: Gated, flags: FlagSet, ctx: DialogueGateContext): boolean {
  return (
    (gated.condition === undefined || evaluate(gated.condition, flags)) &&
    (gated.requires ?? []).every((g) => gateMatches(g, ctx)) &&
    !(gated.hidden_if ?? []).some((g) => gateMatches(g, ctx))
  );
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const isBound = (v: unknown): boolean =>
  isObject(v) &&
  Object.keys(v).length > 0 &&
  Object.entries(v).every(([k, n]) => (k === 'min' || k === 'max') && Number.isFinite(n)) &&
  !(typeof v.min === 'number' && typeof v.max === 'number' && v.min > v.max);

/** Validates an untrusted `requires` / `hidden_if` list. */
export function checkDialogueGates(raw: unknown, path: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const bad = (at: string, message: string) =>
    issues.push({ code: 'DIALOGUE_GATE_INVALID', path: at, message, severity: 'error' });
  if (!Array.isArray(raw)) {
    bad(path, 'must be an array of gates');
    return issues;
  }
  raw.forEach((gate: unknown, i) => {
    const at = `${path}[${i}]`;
    // An empty gate matches everybody: as `hidden_if` it would silently remove the choice for good.
    if (!isObject(gate) || Object.keys(gate).length === 0) return bad(at, 'gate must be a non-empty object');
    for (const k of Object.keys(gate)) {
      if (!['state', 'stats', 'relationship'].includes(k)) bad(`${at}.${k}`, `unknown gate field '${k}'`);
    }
    if (gate.state !== undefined && !(isObject(gate.state) && Object.values(gate.state).every((v) => typeof v === 'string'))) {
      bad(`${at}.state`, 'state must map key -> string');
    }
    if (gate.stats !== undefined && !(isObject(gate.stats) && Object.values(gate.stats).every(isBound))) {
      bad(`${at}.stats`, 'stats must map key -> { min?, max? }');
    }
    if (gate.relationship === undefined) return;
    const rel = gate.relationship;
    const relAt = `${at}.relationship`;
    if (!isObject(rel)) return bad(relAt, 'relationship must be an object');
    for (const k of Object.keys(rel)) {
      if (!['character', 'gate', 'assume_stranger'].includes(k)) bad(`${relAt}.${k}`, `unknown field '${k}'`);
    }
    if (!isValidSlug(rel.character)) bad(`${relAt}.character`, 'must be a character slug');
    if (rel.assume_stranger !== undefined && typeof rel.assume_stranger !== 'boolean') bad(`${relAt}.assume_stranger`, 'must be a boolean');
    issues.push(...checkRelationshipGate(rel.gate, `${relAt}.gate`));
    if (isObject(rel.gate)) {
      for (const k of ['timeOfDay', 'when']) {
        if (rel.gate[k] !== undefined) bad(`${relAt}.gate.${k}`, `'${k}' is not supported in a dialogue gate`);
      }
    }
  });
  return issues;
}
