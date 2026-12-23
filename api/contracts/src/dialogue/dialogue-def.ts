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
import { isValidSlug } from '../scene/slug.js';
import { createValidationResult, type ValidationIssue, type ValidationResult } from '../validation/issue.js';
import { isValidFlagSlug, validateEffects, validateVisual, type DialogueEffects, type DialogueVisual } from './dialogue-effects.js';
import { checkDialogueGates, type Gated } from './dialogue-gate.js';
import { DIALOGUE_ISSUE_CODES, checkUnknownKeys, isPlainObject, issue } from './dialogue-issue.js';

export { DIALOGUE_ISSUE_CODES, type DialogueIssueCode } from './dialogue-issue.js';
export type { DialogueEffects, DialogueVisual, RelationshipSet } from './dialogue-effects.js';

export const DIALOGUE_SCHEMA_VERSION = 1 as const;

export const DIALOGUE_NODE_TYPES = ['narrator', 'character', 'choice', 'system', 'monologue'] as const;
export type DialogueNodeType = (typeof DIALOGUE_NODE_TYPES)[number];

export interface DialogueChoiceDef extends Gated {
  id: string;
  text: string;
  next_node_id: string;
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
  visual?: DialogueVisual;
}

/** The root gates decide whether the dialogue can be started; they are not re-checked once it is under way. */
export interface DialogueDef extends Gated {
  schema_version: typeof DIALOGUE_SCHEMA_VERSION;
  slug: string;
  title: string;
  start_node_id: string;
  nodes: Record<string, DialogueNodeDef>;
}

export class InvalidDialogueDefError extends Error {
  readonly issues: ValidationIssue[];

  constructor(issues: ValidationIssue[]) {
    super(`Invalid dialogue definition: ${issues.map((i) => `${i.path || '<root>'}: ${i.message}`).join('; ')}`);
    this.name = 'InvalidDialogueDefError';
    this.issues = issues;
  }
}

const ROOT_KEYS = new Set(['schema_version', 'slug', 'title', 'start_node_id', 'nodes', 'condition', 'requires', 'hidden_if']);
const NODE_KEYS = new Set(['id', 'type', 'speaker_id', 'text', 'thought', 'is_end', 'condition', 'choices', 'effects', 'visual']);
const CHOICE_KEYS = new Set(['id', 'text', 'next_node_id', 'condition', 'requires', 'hidden_if', 'time_block_cost', 'effects']);
function validateGates(raw: Record<string, unknown>, at: string, issues: ValidationIssue[]): void {
  const p = (k: string) => (at ? `${at}.${k}` : k);
  if (raw.condition !== undefined) validateCondition(raw.condition, p('condition'), issues);
  if (raw.requires !== undefined) issues.push(...checkDialogueGates(raw.requires, p('requires')));
  if (raw.hidden_if !== undefined) issues.push(...checkDialogueGates(raw.hidden_if, p('hidden_if')));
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
  validateGates(value, '', issues);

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
    if (rawNode.visual !== undefined) validateVisual(rawNode.visual, `${at}.visual`, issues);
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
          validateGates(rawChoice, cat, issues);
          if (rawChoice.effects !== undefined) {
            validateEffects(rawChoice.effects, `${cat}.effects`, issues);
          }
        });
      }
    }
  }

  return createValidationResult(issues);
}

function canonicalGates(g: Gated): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (g.condition !== undefined) out.condition = conditionToJSON(g.condition);
  if (g.requires !== undefined) out.requires = g.requires;
  if (g.hidden_if !== undefined) out.hidden_if = g.hidden_if;
  return out;
}

function canonicalChoice(c: DialogueChoiceDef): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: c.id,
    next_node_id: c.next_node_id,
    text: c.text,
    ...canonicalGates(c),
  };
  if (c.effects !== undefined) out.effects = c.effects;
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
  if (n.effects !== undefined) out.effects = n.effects;
  if (n.is_end !== undefined) out.is_end = n.is_end;
  if (n.speaker_id !== undefined) out.speaker_id = n.speaker_id;
  if (n.thought !== undefined) out.thought = n.thought;
  if (n.visual !== undefined) out.visual = n.visual;
  return out;
}

function canonicalValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonicalValue);
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      if (v[k] === undefined) continue;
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
  const { condition, hidden_if, requires } = canonicalValue(canonicalGates(def)) as Record<string, unknown>;
  return {
    ...(condition !== undefined ? { condition } : {}),
    ...(hidden_if !== undefined ? { hidden_if } : {}),
    nodes: sortedNodes,
    ...(requires !== undefined ? { requires } : {}),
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
    if (rn.effects !== undefined) node.effects = structuredClone(rn.effects) as DialogueEffects;
    if (rn.visual !== undefined) node.visual = structuredClone(rn.visual) as DialogueVisual;
    if (Array.isArray(rn.choices)) {
      node.choices = (rn.choices as Record<string, unknown>[]).map((rc) => {
        const c: DialogueChoiceDef = {
          id: rc.id as string,
          text: rc.text as string,
          next_node_id: rc.next_node_id as string,
          ...gatesFromJSON(rc),
        };
        if (rc.time_block_cost !== undefined) c.time_block_cost = rc.time_block_cost as number;
        if (rc.effects !== undefined) c.effects = structuredClone(rc.effects) as DialogueEffects;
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
    ...gatesFromJSON(raw),
    nodes,
  };
}

function gatesFromJSON(raw: Record<string, unknown>): Gated {
  const out: Gated = {};
  if (raw.condition !== undefined) out.condition = conditionFromJSON(raw.condition);
  if (raw.requires !== undefined) out.requires = structuredClone(raw.requires) as Gated['requires'];
  if (raw.hidden_if !== undefined) out.hidden_if = structuredClone(raw.hidden_if) as Gated['hidden_if'];
  return out;
}

function collectNodeOrChoiceFlags(
  obj: Record<string, unknown>,
  basePath: string,
  out: Array<{ flag: string; path: string }>,
): void {
  const at = basePath ? `${basePath}.` : '';
  if (isConditionExpr(obj.condition)) {
    for (const f of extractFlagSlugs(obj.condition)) out.push({ flag: f, path: `${at}condition` });
  }
  if (isPlainObject(obj.effects) && isPlainObject(obj.effects.flag_set)) {
    for (const k of Object.keys(obj.effects.flag_set)) out.push({ flag: k, path: `${at}effects.flag_set.${k}` });
  }
}

/** Path-aware, shape-tolerant extractor for the flag slugs in a dialogue, root gates included (shared by planning). */
export function extractDialogueFlagRefs(dialogue: unknown): Array<{ flag: string; path: string }> {
  const out: Array<{ flag: string; path: string }> = [];
  if (!isPlainObject(dialogue)) return out;
  collectNodeOrChoiceFlags(dialogue, '', out);
  if (!isPlainObject(dialogue.nodes)) return out;
  for (const [nid, node] of Object.entries(dialogue.nodes)) {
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

/** Extracts all flag slugs referenced in root/node/choice conditions or effects.flag_set (sorted, unique). */
export function extractDialogueFlags(def: DialogueDef): string[] {
  return [...new Set(extractDialogueFlagRefs(def).map((r) => r.flag))].sort();
}

/** Every character slug a dialogue names: speakers, relationship targets and relationship gates. */
export function extractDialogueCharacterRefs(def: DialogueDef): Array<{ slug: string; path: string }> {
  const out: Array<{ slug: string; path: string }> = [];
  const gates = (g: Gated, at: string) => {
    for (const key of ['requires', 'hidden_if'] as const) {
      g[key]?.forEach((gate, i) => {
        if (gate.relationship) out.push({ slug: gate.relationship.character, path: `${at}${key}[${i}].relationship.character` });
      });
    }
  };
  const effects = (e: DialogueEffects | undefined, at: string) => {
    for (const key of ['relationship_delta', 'relationship_set'] as const) {
      for (const slug of Object.keys(e?.[key] ?? {})) out.push({ slug, path: `${at}effects.${key}.${slug}` });
    }
  };
  gates(def, '');
  for (const [nid, node] of Object.entries(def.nodes)) {
    if (node.speaker_id) out.push({ slug: node.speaker_id, path: `nodes.${nid}.speaker_id` });
    effects(node.effects, `nodes.${nid}.`);
    node.choices?.forEach((c, i) => {
      gates(c, `nodes.${nid}.choices[${i}].`);
      effects(c.effects, `nodes.${nid}.choices[${i}].`);
    });
  }
  return out;
}
