// api/contracts/src/dialogue/dialogue-def.ts
// SC-407: Pure, revision-scoped dialogue tree contract, canonical JSON, and validator.
// Zero external dependencies beyond api/contracts internals.

import {
  extractFlagSlugs,
  fromJSON as conditionFromJSON,
  isConditionExpr,
  toJSON as conditionToJSON,
  type ConditionExpr,
} from '../condition/expression.js';
import { FLAG_SLUG_PATTERN } from '../flags/flag-definition.js';
import { isValidSlug } from '../scene/slug.js';
import { RELATIONSHIP_AXES, RELATIONSHIP_AXIS_RANGES, type RelationshipAxis } from '../gate/relationship-gate.js';
import { createValidationResult, type ValidationIssue, type ValidationResult } from '../validation/issue.js';

export const DIALOGUE_SCHEMA_VERSION = 1 as const;

export const DIALOGUE_NODE_TYPES = ['narrator', 'character', 'choice', 'system', 'monologue'] as const;
export type DialogueNodeType = (typeof DIALOGUE_NODE_TYPES)[number];

export interface DialogueEffects {
  flag_set?: Record<string, boolean>;
  state_set?: Record<string, string>;
  stat_set?: Record<string, number>;
  story_beat?: string;
  /** SC-811: per-character relationship axis deltas (character slug -> axis -> delta). */
  relationship_delta?: Record<string, Partial<Record<RelationshipAxis, number>>>;
}

export interface DialogueChoiceDef {
  id: string;
  text: string;
  next_node_id: string;
  condition?: ConditionExpr;
  time_block_cost?: number;
  effects?: DialogueEffects;
}

export interface DialogueNodeDef {
  id: string;
  type: DialogueNodeType;
  speaker_id?: string;
  text: string;
  thought?: string;
  is_end?: boolean;
  condition?: ConditionExpr;
  choices?: DialogueChoiceDef[];
  effects?: DialogueEffects;
}

export interface DialogueDef {
  schema_version: typeof DIALOGUE_SCHEMA_VERSION;
  slug: string;
  title: string;
  start_node_id: string;
  nodes: Record<string, DialogueNodeDef>;
}

export const DIALOGUE_ISSUE_CODES = {
  DIALOGUE_NOT_OBJECT: 'DIALOGUE_NOT_OBJECT',
  DIALOGUE_SCHEMA_VERSION_MISMATCH: 'DIALOGUE_SCHEMA_VERSION_MISMATCH',
  DIALOGUE_SLUG_INVALID: 'DIALOGUE_SLUG_INVALID',
  DIALOGUE_FIELD_MISSING: 'DIALOGUE_FIELD_MISSING',
  DIALOGUE_FIELD_TYPE: 'DIALOGUE_FIELD_TYPE',
  DIALOGUE_FIELD_UNKNOWN: 'DIALOGUE_FIELD_UNKNOWN',
  DIALOGUE_START_NODE_MISSING: 'DIALOGUE_START_NODE_MISSING',
  DIALOGUE_NODE_INVALID: 'DIALOGUE_NODE_INVALID',
  DIALOGUE_NODE_ID_MISMATCH: 'DIALOGUE_NODE_ID_MISMATCH',
  DIALOGUE_CHOICE_TARGET_MISSING: 'DIALOGUE_CHOICE_TARGET_MISSING',
  DIALOGUE_CHOICE_DUPLICATE_ID: 'DIALOGUE_CHOICE_DUPLICATE_ID',
  DIALOGUE_CONDITION_INVALID: 'DIALOGUE_CONDITION_INVALID',
  DIALOGUE_FLAG_INVALID: 'DIALOGUE_FLAG_INVALID',
} as const;

export type DialogueIssueCode = (typeof DIALOGUE_ISSUE_CODES)[keyof typeof DIALOGUE_ISSUE_CODES];

export class InvalidDialogueDefError extends Error {
  readonly issues: ValidationIssue[];

  constructor(issues: ValidationIssue[]) {
    super(`Invalid dialogue definition: ${issues.map((i) => `${i.path || '<root>'}: ${i.message}`).join('; ')}`);
    this.name = 'InvalidDialogueDefError';
    this.issues = issues;
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isValidFlagSlug = (slug: string): boolean => FLAG_SLUG_PATTERN.test(slug);

const issue = (code: DialogueIssueCode, path: string, message: string): ValidationIssue => ({
  code,
  path,
  message,
  severity: 'error',
});

const ROOT_KEYS = new Set(['schema_version', 'slug', 'title', 'start_node_id', 'nodes']);
const NODE_KEYS = new Set(['id', 'type', 'speaker_id', 'text', 'thought', 'is_end', 'condition', 'choices', 'effects']);
const CHOICE_KEYS = new Set(['id', 'text', 'next_node_id', 'condition', 'time_block_cost', 'effects']);
const EFFECTS_KEYS = new Set(['flag_set', 'state_set', 'stat_set', 'story_beat', 'relationship_delta']);

function checkUnknownKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, at: string, issues: ValidationIssue[]): void {
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_UNKNOWN, at ? `${at}.${k}` : k, `unknown field '${k}'`));
    }
  }
}

function validateEffects(raw: unknown, at: string, issues: ValidationIssue[]): void {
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
}

/** SC-811: character slug -> known axis -> finite delta no larger than the axis span. */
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
      if (!(RELATIONSHIP_AXES as readonly string[]).includes(axis)) {
        issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_UNKNOWN, `${p}.${axis}`, `unknown relationship axis '${axis}'`));
        continue;
      }
      const { min, max } = RELATIONSHIP_AXIS_RANGES[axis as RelationshipAxis];
      if (typeof delta !== 'number' || !Number.isFinite(delta) || Math.abs(delta) > max - min) {
        issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${p}.${axis}`, `delta must be a finite number within +/-${max - min}`));
      }
    }
  }
}

function validateCondition(raw: unknown, at: string, issues: ValidationIssue[]): void {
  if (!isConditionExpr(raw)) {
    issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_CONDITION_INVALID, at, 'invalid condition expression'));
    return;
  }
  for (const slug of extractFlagSlugs(raw)) {
    if (!isValidFlagSlug(slug)) {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FLAG_INVALID, at, `invalid flag slug '${slug}' in condition`));
    }
  }
}

export function validateDialogueDef(value: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!isPlainObject(value)) {
    issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_NOT_OBJECT, '', 'dialogue must be an object'));
    return createValidationResult(issues);
  }
  checkUnknownKeys(value, ROOT_KEYS, '', issues);

  if (value.schema_version !== DIALOGUE_SCHEMA_VERSION) {
    issues.push(
      issue(
        DIALOGUE_ISSUE_CODES.DIALOGUE_SCHEMA_VERSION_MISMATCH,
        'schema_version',
        `schema_version must be ${DIALOGUE_SCHEMA_VERSION}`,
      ),
    );
  }

  if (typeof value.slug !== 'string' || !isValidSlug(value.slug)) {
    issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_SLUG_INVALID, 'slug', `slug '${String(value.slug)}' is invalid`));
  }

  if (typeof value.title !== 'string' || value.title.trim().length === 0) {
    issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_MISSING, 'title', 'title must be a non-empty string'));
  }

  if (typeof value.start_node_id !== 'string' || value.start_node_id.length === 0) {
    issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_MISSING, 'start_node_id', 'start_node_id must be a non-empty string'));
  }

  if (!isPlainObject(value.nodes)) {
    issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, 'nodes', 'nodes must be a Record<string, DialogueNodeDef>'));
    return createValidationResult(issues);
  }

  const nodes = value.nodes as Record<string, unknown>;
  if (typeof value.start_node_id === 'string' && value.start_node_id.length > 0 && !Object.hasOwn(nodes, value.start_node_id)) {
    issues.push(
      issue(
        DIALOGUE_ISSUE_CODES.DIALOGUE_START_NODE_MISSING,
        'start_node_id',
        `start_node_id '${value.start_node_id}' does not exist in nodes`,
      ),
    );
  }

  for (const [key, rawNode] of Object.entries(nodes)) {
    const at = `nodes.${key}`;
    if (!isPlainObject(rawNode)) {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_NODE_INVALID, at, 'node must be an object'));
      continue;
    }
    checkUnknownKeys(rawNode, NODE_KEYS, at, issues);
    if (rawNode.id !== key) {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_NODE_ID_MISMATCH, `${at}.id`, `node id '${String(rawNode.id)}' does not match key '${key}'`));
    }
    if (typeof rawNode.type !== 'string' || !(DIALOGUE_NODE_TYPES as readonly string[]).includes(rawNode.type)) {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${at}.type`, `invalid node type '${String(rawNode.type)}'`));
    }
    if (typeof rawNode.text !== 'string') {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${at}.text`, 'text must be a string'));
    }
    if (rawNode.speaker_id !== undefined && typeof rawNode.speaker_id !== 'string') {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${at}.speaker_id`, 'speaker_id must be a string'));
    }
    if (rawNode.thought !== undefined && typeof rawNode.thought !== 'string') {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${at}.thought`, 'thought must be a string'));
    }
    if (rawNode.is_end !== undefined && typeof rawNode.is_end !== 'boolean') {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${at}.is_end`, 'is_end must be a boolean'));
    }
    if (rawNode.condition !== undefined) {
      validateCondition(rawNode.condition, `${at}.condition`, issues);
    }
    if (rawNode.effects !== undefined) {
      validateEffects(rawNode.effects, `${at}.effects`, issues);
    }
    if (rawNode.choices !== undefined) {
      if (!Array.isArray(rawNode.choices)) {
        issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${at}.choices`, 'choices must be an array'));
      } else {
        const seenChoiceIds = new Set<string>();
        rawNode.choices.forEach((rawChoice, idx) => {
          const cat = `${at}.choices[${idx}]`;
          if (!isPlainObject(rawChoice)) {
            issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, cat, 'choice must be an object'));
            return;
          }
          checkUnknownKeys(rawChoice, CHOICE_KEYS, cat, issues);
          if (typeof rawChoice.id !== 'string' || rawChoice.id.length === 0) {
            issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_MISSING, `${cat}.id`, 'choice id must be a non-empty string'));
          } else if (seenChoiceIds.has(rawChoice.id)) {
            issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_CHOICE_DUPLICATE_ID, `${cat}.id`, `duplicate choice id '${rawChoice.id}'`));
          } else {
            seenChoiceIds.add(rawChoice.id);
          }
          if (typeof rawChoice.text !== 'string') {
            issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${cat}.text`, 'choice text must be a string'));
          }
          if (typeof rawChoice.next_node_id !== 'string' || rawChoice.next_node_id.length === 0) {
            issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_MISSING, `${cat}.next_node_id`, 'next_node_id must be a non-empty string'));
          } else if (!Object.hasOwn(nodes, rawChoice.next_node_id)) {
            issues.push(
              issue(
                DIALOGUE_ISSUE_CODES.DIALOGUE_CHOICE_TARGET_MISSING,
                `${cat}.next_node_id`,
                `choice target '${rawChoice.next_node_id}' does not exist in nodes`,
              ),
            );
          }
          if (rawChoice.time_block_cost !== undefined && (typeof rawChoice.time_block_cost !== 'number' || !Number.isInteger(rawChoice.time_block_cost) || rawChoice.time_block_cost < 0)) {
            issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_TYPE, `${cat}.time_block_cost`, 'time_block_cost must be a non-negative integer'));
          }
          if (rawChoice.condition !== undefined) {
            validateCondition(rawChoice.condition, `${cat}.condition`, issues);
          }
          if (rawChoice.effects !== undefined) {
            validateEffects(rawChoice.effects, `${cat}.effects`, issues);
          }
        });
      }
    }
  }

  return createValidationResult(issues);
}

function canonicalEffects(e: DialogueEffects): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (e.flag_set !== undefined) {
    out.flag_set = Object.fromEntries(Object.keys(e.flag_set).sort().map((k) => [k, e.flag_set![k]]));
  }
  if (e.stat_set !== undefined) {
    out.stat_set = Object.fromEntries(Object.keys(e.stat_set).sort().map((k) => [k, e.stat_set![k]]));
  }
  if (e.state_set !== undefined) {
    out.state_set = Object.fromEntries(Object.keys(e.state_set).sort().map((k) => [k, e.state_set![k]]));
  }
  if (e.story_beat !== undefined) out.story_beat = e.story_beat;
  if (e.relationship_delta !== undefined) {
    out.relationship_delta = Object.fromEntries(
      Object.keys(e.relationship_delta).sort().map((slug) => {
        const axes = e.relationship_delta![slug];
        return [slug, Object.fromEntries(Object.keys(axes).sort().map((a) => [a, axes[a as RelationshipAxis]]))];
      }),
    );
  }
  return out;
}

function canonicalChoice(c: DialogueChoiceDef): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: c.id,
    next_node_id: c.next_node_id,
    text: c.text,
  };
  if (c.condition !== undefined) out.condition = conditionToJSON(c.condition);
  if (c.effects !== undefined) out.effects = canonicalEffects(c.effects);
  if (c.time_block_cost !== undefined) out.time_block_cost = c.time_block_cost;
  return out;
}

function canonicalNode(n: DialogueNodeDef): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: n.id,
    text: n.text,
    type: n.type,
  };
  if (n.choices !== undefined) out.choices = n.choices.map(canonicalChoice);
  if (n.condition !== undefined) out.condition = conditionToJSON(n.condition);
  if (n.effects !== undefined) out.effects = canonicalEffects(n.effects);
  if (n.is_end !== undefined) out.is_end = n.is_end;
  if (n.speaker_id !== undefined) out.speaker_id = n.speaker_id;
  if (n.thought !== undefined) out.thought = n.thought;
  return out;
}

function canonicalValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonicalValue);
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      Object.defineProperty(out, k, { value: canonicalValue(v[k]), enumerable: true, configurable: true, writable: true });
    }
    return out;
  }
  return v;
}

/** Canonical JSON representation (deeply key-sorted at every level). */
export function dialogueDefToJSON(def: DialogueDef): Record<string, unknown> {
  const sortedNodes: Record<string, unknown> = {};
  for (const k of Object.keys(def.nodes).sort()) {
    Object.defineProperty(sortedNodes, k, { value: canonicalValue(canonicalNode(def.nodes[k])), enumerable: true, configurable: true, writable: true });
  }
  return {
    nodes: sortedNodes,
    schema_version: DIALOGUE_SCHEMA_VERSION,
    slug: def.slug,
    start_node_id: def.start_node_id,
    title: def.title,
  };
}

/** Strict parse of an untrusted DialogueDef JSON object. */
export function dialogueDefFromJSON(value: unknown): DialogueDef {
  const res = validateDialogueDef(value);
  if (!res.valid) {
    throw new InvalidDialogueDefError(res.issues);
  }
  const raw = value as Record<string, unknown>;
  const rawNodes = raw.nodes as Record<string, Record<string, unknown>>;
  const nodes: Record<string, DialogueNodeDef> = {};
  for (const key of Object.keys(rawNodes).sort()) {
    const rn = rawNodes[key];
    const node: DialogueNodeDef = {
      id: rn.id as string,
      type: rn.type as DialogueNodeType,
      text: rn.text as string,
    };
    if (rn.speaker_id !== undefined) node.speaker_id = rn.speaker_id as string;
    if (rn.thought !== undefined) node.thought = rn.thought as string;
    if (rn.is_end !== undefined) node.is_end = rn.is_end as boolean;
    if (rn.condition !== undefined) node.condition = conditionFromJSON(rn.condition);
    if (rn.effects !== undefined) node.effects = cloneEffects(rn.effects as DialogueEffects);
    if (Array.isArray(rn.choices)) {
      node.choices = (rn.choices as Record<string, unknown>[]).map((rc) => {
        const c: DialogueChoiceDef = {
          id: rc.id as string,
          text: rc.text as string,
          next_node_id: rc.next_node_id as string,
        };
        if (rc.time_block_cost !== undefined) c.time_block_cost = rc.time_block_cost as number;
        if (rc.condition !== undefined) c.condition = conditionFromJSON(rc.condition);
        if (rc.effects !== undefined) c.effects = cloneEffects(rc.effects as DialogueEffects);
        return c;
      });
    }
    Object.defineProperty(nodes, key, { value: node, enumerable: true, configurable: true, writable: true });
  }
  return {
    schema_version: DIALOGUE_SCHEMA_VERSION,
    slug: raw.slug as string,
    title: raw.title as string,
    start_node_id: raw.start_node_id as string,
    nodes,
  };
}

function cloneEffects(e: DialogueEffects): DialogueEffects {
  const out: DialogueEffects = {};
  if (e.flag_set !== undefined) out.flag_set = { ...e.flag_set };
  if (e.state_set !== undefined) out.state_set = { ...e.state_set };
  if (e.stat_set !== undefined) out.stat_set = { ...e.stat_set };
  if (e.story_beat !== undefined) out.story_beat = e.story_beat;
  if (e.relationship_delta !== undefined) {
    out.relationship_delta = Object.fromEntries(Object.entries(e.relationship_delta).map(([k, v]) => [k, { ...v }]));
  }
  return out;
}

function collectNodeOrChoiceFlags(
  obj: Record<string, unknown>,
  basePath: string,
  out: Array<{ flag: string; path: string }>,
): void {
  if (isConditionExpr(obj.condition)) {
    for (const f of extractFlagSlugs(obj.condition)) out.push({ flag: f, path: `${basePath}.condition` });
  }
  if (isPlainObject(obj.effects) && isPlainObject(obj.effects.flag_set)) {
    for (const k of Object.keys(obj.effects.flag_set)) out.push({ flag: k, path: `${basePath}.effects.flag_set.${k}` });
  }
}

/** Path-aware, shape-tolerant extractor for flag slugs in a dialogue `nodes` map (shared by planning). */
export function extractDialogueFlagRefs(nodes: unknown): Array<{ flag: string; path: string }> {
  const out: Array<{ flag: string; path: string }> = [];
  if (!isPlainObject(nodes)) return out;
  for (const [nid, node] of Object.entries(nodes)) {
    if (!isPlainObject(node)) continue;
    collectNodeOrChoiceFlags(node, `nodes.${nid}`, out);
    if (Array.isArray(node.choices)) {
      node.choices.forEach((choice, ci) => {
        if (isPlainObject(choice)) collectNodeOrChoiceFlags(choice, `nodes.${nid}.choices[${ci}]`, out);
      });
    }
  }
  return out;
}

/** Extracts all flag slugs referenced in node/choice conditions or effects.flag_set (sorted, unique). */
export function extractDialogueFlags(def: DialogueDef): string[] {
  return [...new Set(extractDialogueFlagRefs(def.nodes).map((r) => r.flag))].sort();
}
