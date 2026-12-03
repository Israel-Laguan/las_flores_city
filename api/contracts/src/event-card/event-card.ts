// api/contracts/src/event-card/event-card.ts
// #166: Posture-driven EventCard contract for friction/reconciliation/date beats between authored acts.

import {
  checkRelationshipGate,
  relationshipGateFromJSON,
  relationshipGateToJSON,
  type RelationshipGate,
} from '../gate/relationship-gate.js';
import { isValidSlug } from '../scene/slug.js';
import { createValidationResult, type ValidationIssue, type ValidationResult } from '../validation/issue.js';

export const EVENT_CARD_SCHEMA_VERSION = 1 as const;

export const EVENT_CARD_CATEGORIES = [
  'conflict',
  'mundane_date',
  'vulnerability',
  'social_complication',
  'reconciliation',
] as const;

export type EventCardCategory = (typeof EVENT_CARD_CATEGORIES)[number];

export interface EventCard {
  slug: string;
  category: EventCardCategory;
  character?: string;
  gate: RelationshipGate;
  weight: number;
  scene_slug: string;
  cooldown_days: number;
}

export const EVENT_CARD_JSON_KEYS = [
  'category',
  'character',
  'cooldown_days',
  'gate',
  'scene_slug',
  'schema_version',
  'slug',
  'weight',
] as const;

export const EVENT_CARD_REQUIRED_KEYS = [
  'category',
  'cooldown_days',
  'gate',
  'scene_slug',
  'schema_version',
  'slug',
  'weight',
] as const;

export const EVENT_CARD_ISSUE_CODES = {
  CARD_NOT_OBJECT: 'CARD_NOT_OBJECT',
  CARD_FIELD_UNKNOWN: 'CARD_FIELD_UNKNOWN',
  CARD_FIELD_MISSING: 'CARD_FIELD_MISSING',
  CARD_SCHEMA_VERSION_MISMATCH: 'CARD_SCHEMA_VERSION_MISMATCH',
  CARD_SLUG_INVALID: 'CARD_SLUG_INVALID',
  CARD_CHARACTER_INVALID: 'CARD_CHARACTER_INVALID',
  CARD_SCENE_SLUG_INVALID: 'CARD_SCENE_SLUG_INVALID',
  CARD_CATEGORY_INVALID: 'CARD_CATEGORY_INVALID',
  CARD_WEIGHT_INVALID: 'CARD_WEIGHT_INVALID',
  CARD_COOLDOWN_INVALID: 'CARD_COOLDOWN_INVALID',
  CARD_GATE_INVALID: 'CARD_GATE_INVALID',
} as const;

export type EventCardIssueCode = (typeof EVENT_CARD_ISSUE_CODES)[keyof typeof EVENT_CARD_ISSUE_CODES];
export type EventCardIssue = ValidationIssue<EventCardIssueCode>;
export type EventCardValidationResult = ValidationResult<EventCardIssueCode>;

export class InvalidEventCardError extends Error {
  constructor(readonly issues: EventCardIssue[]) {
    super(`invalid event card: ${issues.map((i) => `${i.path || '<root>'}: ${i.message}`).join('; ')}`);
    this.name = 'InvalidEventCardError';
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function validateEventCard(input: unknown): EventCardValidationResult {
  const issues: EventCardIssue[] = [];
  const add = (code: EventCardIssueCode, path: string, message: string) =>
    issues.push({ code, path, message, severity: 'error' });

  if (!isPlainObject(input)) {
    add('CARD_NOT_OBJECT', '', 'event card must be a plain object');
    return createValidationResult(issues);
  }

  for (const key of Object.keys(input)) {
    if (!(EVENT_CARD_JSON_KEYS as readonly string[]).includes(key)) {
      add('CARD_FIELD_UNKNOWN', key, `unknown field '${key}'`);
    }
  }
  for (const key of EVENT_CARD_REQUIRED_KEYS) {
    if (input[key] === undefined) {
      add('CARD_FIELD_MISSING', key, `'${key}' is required`);
    }
  }

  if (input.schema_version !== undefined && input.schema_version !== EVENT_CARD_SCHEMA_VERSION) {
    add('CARD_SCHEMA_VERSION_MISMATCH', 'schema_version', `'schema_version' must be ${EVENT_CARD_SCHEMA_VERSION}`);
  }
  if (input.slug !== undefined && !isValidSlug(input.slug)) {
    add('CARD_SLUG_INVALID', 'slug', `'slug' must be an identifier-valid slug`);
  }
  if (input.character !== undefined && !isValidSlug(input.character)) {
    add('CARD_CHARACTER_INVALID', 'character', `'character' must be an identifier-valid slug`);
  }
  if (input.scene_slug !== undefined && !isValidSlug(input.scene_slug)) {
    add('CARD_SCENE_SLUG_INVALID', 'scene_slug', `'scene_slug' must be an identifier-valid slug`);
  }
  if (
    input.category !== undefined &&
    (typeof input.category !== 'string' || !(EVENT_CARD_CATEGORIES as readonly string[]).includes(input.category))
  ) {
    add('CARD_CATEGORY_INVALID', 'category', `invalid category '${String(input.category)}'`);
  }
  if (
    input.weight !== undefined &&
    (typeof input.weight !== 'number' || !Number.isSafeInteger(input.weight) || input.weight < 1)
  ) {
    add('CARD_WEIGHT_INVALID', 'weight', `'weight' must be an integer >= 1`);
  }
  if (
    input.cooldown_days !== undefined &&
    (typeof input.cooldown_days !== 'number' || !Number.isSafeInteger(input.cooldown_days) || input.cooldown_days < 0)
  ) {
    add('CARD_COOLDOWN_INVALID', 'cooldown_days', `'cooldown_days' must be an integer >= 0`);
  }
  if (input.gate !== undefined) {
    for (const gi of checkRelationshipGate(input.gate, 'gate')) {
      add('CARD_GATE_INVALID', gi.path, `${gi.code}: ${gi.message}`);
    }
  }

  return createValidationResult(issues);
}

export function eventCardFromJSON(input: unknown): EventCard {
  const res = validateEventCard(input);
  if (!res.valid) throw new InvalidEventCardError(res.issues);
  const raw = input as Record<string, unknown>;
  const card: EventCard = {
    slug: raw.slug as string,
    category: raw.category as EventCardCategory,
    gate: relationshipGateFromJSON(raw.gate),
    weight: raw.weight as number,
    scene_slug: raw.scene_slug as string,
    cooldown_days: raw.cooldown_days as number,
  };
  if (raw.character !== undefined) card.character = raw.character as string;
  return card;
}

export function eventCardToJSON(card: EventCard): Record<string, unknown> {
  const out: Record<string, unknown> = {
    category: card.category,
  };
  if (card.character !== undefined) out.character = card.character;
  out.cooldown_days = card.cooldown_days;
  out.gate = relationshipGateToJSON(card.gate);
  out.scene_slug = card.scene_slug;
  out.schema_version = EVENT_CARD_SCHEMA_VERSION;
  out.slug = card.slug;
  out.weight = card.weight;
  return out;
}
