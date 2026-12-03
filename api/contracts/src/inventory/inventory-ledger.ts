// api/contracts/src/inventory/inventory-ledger.ts
// SC-1004: Per-character item possession ledger contract (per SC-S9 spike verdict).

import { isValidSlug } from '../scene/slug.js';
import { createValidationResult, type ValidationIssue, type ValidationResult } from '../validation/issue.js';

/** Active in v1: acquired | retired | consumed | lost. */
export const ITEM_POSSESSION_STATES = ['acquired', 'retired', 'consumed', 'lost'] as const;
export type ItemPossessionState = (typeof ITEM_POSSESSION_STATES)[number];

export const ITEM_EVENT_OPS = ['acquire', 'give', 'use', 'consume', 'lose', 'retire'] as const;
export type ItemEventOp = (typeof ITEM_EVENT_OPS)[number];

export interface ItemEvent {
  readonly op: ItemEventOp;
  readonly character_id: string;
  readonly item_id: string;
  readonly source_scene: string;
  readonly recipient_id?: string;
  readonly story_beat?: string;
}

export interface HasItemEdgeRow {
  readonly from_type: 'character';
  readonly from_slug: string;
  readonly edge_kind: 'has_item';
  readonly to_type: 'item';
  readonly to_slug: string;
  readonly attrs: {
    readonly state: ItemPossessionState;
    readonly source_scene: string;
    readonly story_beat?: string;
  };
}

export const ITEM_EVENT_ISSUE_CODES = {
  ITEM_EVENT_NOT_OBJECT: 'ITEM_EVENT_NOT_OBJECT',
  ITEM_EVENT_OP_INVALID: 'ITEM_EVENT_OP_INVALID',
  ITEM_EVENT_CHARACTER_INVALID: 'ITEM_EVENT_CHARACTER_INVALID',
  ITEM_EVENT_ITEM_INVALID: 'ITEM_EVENT_ITEM_INVALID',
  ITEM_EVENT_SCENE_INVALID: 'ITEM_EVENT_SCENE_INVALID',
  ITEM_EVENT_RECIPIENT_INVALID: 'ITEM_EVENT_RECIPIENT_INVALID',
  ITEM_EVENT_SELF_GIVE: 'ITEM_EVENT_SELF_GIVE',
  ITEM_EVENT_STORY_BEAT_INVALID: 'ITEM_EVENT_STORY_BEAT_INVALID',
} as const;

export type ItemEventIssueCode = (typeof ITEM_EVENT_ISSUE_CODES)[keyof typeof ITEM_EVENT_ISSUE_CODES];

const OP_SET: ReadonlySet<string> = new Set(ITEM_EVENT_OPS);
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const safeStr = (v: unknown): string =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v == null ? String(v) : typeof v;

/** Validates an ItemEvent possession transition input. */
export function validateItemEvent(raw: unknown): ValidationResult<ItemEventIssueCode> {
  const issues: ValidationIssue<ItemEventIssueCode>[] = [];
  const err = (code: ItemEventIssueCode, path: string, message: string) =>
    issues.push({ code, path, message, severity: 'error' });

  if (!isPlainObject(raw)) {
    err(ITEM_EVENT_ISSUE_CODES.ITEM_EVENT_NOT_OBJECT, '', 'item event must be an object');
    return createValidationResult(issues);
  }

  if (typeof raw.op !== 'string' || !OP_SET.has(raw.op)) {
    err(ITEM_EVENT_ISSUE_CODES.ITEM_EVENT_OP_INVALID, 'op', `invalid item op '${safeStr(raw.op)}'`);
  }
  if (!isValidSlug(raw.character_id)) {
    err(
      ITEM_EVENT_ISSUE_CODES.ITEM_EVENT_CHARACTER_INVALID,
      'character_id',
      `invalid character_id '${safeStr(raw.character_id)}'`,
    );
  }
  if (!isValidSlug(raw.item_id)) {
    err(ITEM_EVENT_ISSUE_CODES.ITEM_EVENT_ITEM_INVALID, 'item_id', `invalid item_id '${safeStr(raw.item_id)}'`);
  }
  if (!isValidSlug(raw.source_scene)) {
    err(
      ITEM_EVENT_ISSUE_CODES.ITEM_EVENT_SCENE_INVALID,
      'source_scene',
      `invalid source_scene '${safeStr(raw.source_scene)}'`,
    );
  }
  if (raw.op === 'give') {
    if (!isValidSlug(raw.recipient_id)) {
      err(
        ITEM_EVENT_ISSUE_CODES.ITEM_EVENT_RECIPIENT_INVALID,
        'recipient_id',
        'give event requires a valid recipient_id',
      );
    } else if (raw.recipient_id === raw.character_id) {
      err(
        ITEM_EVENT_ISSUE_CODES.ITEM_EVENT_SELF_GIVE,
        'recipient_id',
        'give event recipient_id cannot equal character_id',
      );
    }
  }
  if (raw.story_beat !== undefined && !isValidSlug(raw.story_beat)) {
    err(
      ITEM_EVENT_ISSUE_CODES.ITEM_EVENT_STORY_BEAT_INVALID,
      'story_beat',
      `invalid story_beat '${safeStr(raw.story_beat)}'`,
    );
  }

  return createValidationResult(issues);
}
