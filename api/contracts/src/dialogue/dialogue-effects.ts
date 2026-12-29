// SC-407 / SC-901: what a dialogue node or choice changes (effects) and how a node is staged (visual).
import { isReservedFlagSlug } from '../flags/canon-flag.js';
import { FLAG_SLUG_PATTERN } from '../flags/flag-definition.js';
import {
  RELATIONSHIP_AXIS_RANGES,
  RELATIONSHIP_METER_RANGES,
  type RelationshipAxis,
  type RelationshipMeter,
} from '../gate/relationship-gate.js';
import { isUuid, isValidSlug } from '../scene/slug.js';
import type { ValidationIssue } from '../validation/issue.js';
import { DIALOGUE_ISSUE_CODES, checkUnknownKeys, isPlainObject, issue } from './dialogue-issue.js';

/** Non-additive relationship writes: each key overwrites. */
export interface RelationshipSet {
  status?: string;
  flags?: Record<string, boolean>;
  memory?: Record<string, number>;
}

export interface DialogueEffects {
  flag_set?: Record<string, boolean>;
  /** The value `NOW` is stored as the ISO time the effect was applied. */
  state_set?: Record<string, string>;
  stat_set?: Record<string, number>;
  story_beat?: string;
  /** SC-811: per-character relationship deltas (character slug -> axis or meter -> delta). */
  relationship_delta?: Record<string, Partial<Record<RelationshipAxis | RelationshipMeter, number>>>;
  relationship_set?: Record<string, RelationshipSet>;
  /** Vault item id. */
  vault_unlock?: string;
  alignment_change?: 'loyalist' | 'fugitive';
  /** Paid once per player for each node or choice that carries it. */
  grant_credits?: { amount: number; currency: 'credits' | 'gold_credits' };
}

export const DIALOGUE_MOODS = ['rain', 'tense', 'night', 'soft_bloom', 'alert', 'none'] as const;
export const DIALOGUE_POSITIONS = ['left', 'center', 'right'] as const;
export const DIALOGUE_TRANSITIONS = ['fade', 'slide', 'flash', 'none'] as const;

/** Visual-novel staging hints, passed to the client untouched. */
export interface DialogueVisual {
  expression?: string;
  background?: string;
  mood?: (typeof DIALOGUE_MOODS)[number];
  position?: (typeof DIALOGUE_POSITIONS)[number];
  transition?: (typeof DIALOGUE_TRANSITIONS)[number];
  cinematic?: boolean;
}

export const isValidFlagSlug = (slug: string): boolean => FLAG_SLUG_PATTERN.test(slug);

const EFFECTS_KEYS = new Set([
  'flag_set', 'state_set', 'stat_set', 'story_beat', 'relationship_delta', 'relationship_set',
  'vault_unlock', 'alignment_change', 'grant_credits',
]);
const RELATIONSHIP_RANGES: Readonly<Record<string, { readonly min: number; readonly max: number }>> = {
  ...RELATIONSHIP_AXIS_RANGES,
  ...RELATIONSHIP_METER_RANGES,
};
/** Keys the runtime itself keeps inside a relationship's flags. */
const RESERVED_RELATIONSHIP_FLAGS = ['hangout', 'memory', 'meters'];

const isRecordOf = (v: unknown, type: 'string' | 'number' | 'boolean'): boolean =>
  isPlainObject(v) && Object.values(v).every((x) => typeof x === type && (type !== 'number' || Number.isFinite(x)));

export function validateEffects(raw: unknown, at: string, issues: ValidationIssue[]): void {
  if (!isPlainObject(raw)) {
    issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, at, 'effects must be an object'));
    return;
  }
  checkUnknownKeys(raw, EFFECTS_KEYS, at, issues);
  if (raw.flag_set !== undefined) {
    if (!isPlainObject(raw.flag_set)) {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${at}.flag_set`, 'flag_set must be an object'));
    } else {
      for (const [slug, val] of Object.entries(raw.flag_set)) {
        if (!isValidFlagSlug(slug)) {
          issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FLAG_INVALID, `${at}.flag_set.${slug}`, `invalid flag slug '${slug}'`));
        } else if (isReservedFlagSlug(slug)) {
          issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FLAG_INVALID, `${at}.flag_set.${slug}`, `flag '${slug}' is derived from canon runs and cannot be set`));
        }
        if (typeof val !== 'boolean') {
          issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${at}.flag_set.${slug}`, 'flag_set value must be a boolean'));
        }
      }
    }
  }
  if (raw.state_set !== undefined) {
    if (!isPlainObject(raw.state_set) || Object.values(raw.state_set).some((v) => typeof v !== 'string')) {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${at}.state_set`, 'state_set must be a Record<string, string>'));
    }
  }
  if (raw.stat_set !== undefined) {
    if (!isPlainObject(raw.stat_set) || Object.values(raw.stat_set).some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${at}.stat_set`, 'stat_set must be a Record<string, finite number>'));
    }
  }
  if (raw.story_beat !== undefined && typeof raw.story_beat !== 'string') {
    issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${at}.story_beat`, 'story_beat must be a string'));
  }
  if (raw.relationship_delta !== undefined) validateRelationshipDelta(raw.relationship_delta, `${at}.relationship_delta`, issues);
  if (raw.relationship_set !== undefined) validateRelationshipSet(raw.relationship_set, `${at}.relationship_set`, issues);
  if (raw.vault_unlock !== undefined && !isUuid(raw.vault_unlock)) {
    issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${at}.vault_unlock`, 'vault_unlock must be a vault item UUID'));
  }
  if (raw.alignment_change !== undefined && raw.alignment_change !== 'loyalist' && raw.alignment_change !== 'fugitive') {
    issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${at}.alignment_change`, 'alignment_change must be loyalist or fugitive'));
  }
  if (raw.grant_credits !== undefined) {
    const g = raw.grant_credits;
    const ok =
      isPlainObject(g) &&
      Object.keys(g).every((k) => k === 'amount' || k === 'currency') &&
      Number.isInteger(g.amount) && (g.amount as number) >= 1 && (g.amount as number) <= 100000 &&
      (g.currency === 'credits' || g.currency === 'gold_credits');
    if (!ok) {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${at}.grant_credits`, 'grant_credits needs amount (1-100000) and currency (credits | gold_credits)'));
    }
  }
}

/** SC-811: character slug -> known axis or meter -> integer delta no larger than its span. */
function validateRelationshipDelta(raw: unknown, at: string, issues: ValidationIssue[]): void {
  if (!isPlainObject(raw)) {
    issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, at, 'relationship_delta must be an object'));
    return;
  }
  for (const [slug, axes] of Object.entries(raw)) {
    const p = `${at}.${slug}`;
    if (!isValidSlug(slug)) issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_SLUG_INVALID, p, `invalid character slug '${slug}'`));
    if (!isPlainObject(axes)) {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, p, 'must map axis -> number'));
      continue;
    }
    for (const [axis, delta] of Object.entries(axes)) {
      if (!Object.hasOwn(RELATIONSHIP_RANGES, axis)) {
        issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_UNKNOWN, `${p}.${axis}`, `unknown relationship axis '${axis}'`));
        continue;
      }
      const { min, max } = RELATIONSHIP_RANGES[axis];
      if (typeof delta !== 'number' || !Number.isInteger(delta) || Math.abs(delta) > max - min) {
        issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${p}.${axis}`, `delta must be an integer within +/-${max - min}`));
      }
    }
  }
}

function validateRelationshipSet(raw: unknown, at: string, issues: ValidationIssue[]): void {
  if (!isPlainObject(raw)) {
    issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, at, 'relationship_set must be an object'));
    return;
  }
  for (const [slug, set] of Object.entries(raw)) {
    const p = `${at}.${slug}`;
    if (!isValidSlug(slug)) issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_SLUG_INVALID, p, `invalid character slug '${slug}'`));
    if (!isPlainObject(set)) {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, p, 'must be an object'));
      continue;
    }
    checkUnknownKeys(set, new Set(['status', 'flags', 'memory']), p, issues);
    if (set.status !== undefined && (typeof set.status !== 'string' || set.status === '')) {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${p}.status`, 'status must be a non-empty string'));
    }
    if (set.flags !== undefined && (!isRecordOf(set.flags, 'boolean') || RESERVED_RELATIONSHIP_FLAGS.some((k) => Object.hasOwn(set.flags as object, k)))) {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${p}.flags`, `flags must map flag -> boolean and not use ${RESERVED_RELATIONSHIP_FLAGS.join(', ')}`));
    }
    if (set.memory !== undefined && !isRecordOf(set.memory, 'number')) {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${p}.memory`, 'memory must map key -> number'));
    }
  }
}

export function validateVisual(raw: unknown, at: string, issues: ValidationIssue[]): void {
  const bad = (path: string, message: string) => issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, path, message));
  if (!isPlainObject(raw)) {
    bad(at, 'visual must be an object');
    return;
  }
  checkUnknownKeys(raw, new Set(['expression', 'background', 'mood', 'position', 'transition', 'cinematic']), at, issues);
  for (const k of ['expression', 'background']) {
    if (raw[k] !== undefined && typeof raw[k] !== 'string') bad(`${at}.${k}`, `${k} must be a string`);
  }
  const enums = { mood: DIALOGUE_MOODS, position: DIALOGUE_POSITIONS, transition: DIALOGUE_TRANSITIONS };
  for (const [k, allowed] of Object.entries(enums)) {
    if (raw[k] !== undefined && !(allowed as readonly unknown[]).includes(raw[k])) bad(`${at}.${k}`, `${k} must be one of ${allowed.join(', ')}`);
  }
  if (raw.cinematic !== undefined && typeof raw.cinematic !== 'boolean') bad(`${at}.cinematic`, 'cinematic must be a boolean');
}
