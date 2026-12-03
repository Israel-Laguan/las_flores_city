// api/planning/src/validate/validate-living.ts
// #166: Cross-entity validation for EventCard, Ending, and Season definitions.

import {
  RELATIONSHIP_AXES,
  RELATIONSHIP_AXIS_RANGES,
  TRUE,
  coSatisfiable,
  createValidationResult,
  extractFlagSlugs,
  type Ending,
  type EventCard,
  type IssueSeverity,
  type RelationshipGate,
  type Season,
  type ValidationIssue,
  type ValidationResult,
} from '@las-flores/api-contracts';
import type { ContentLookup } from '../compile/content-lookup.js';

export const LIVING_ISSUE_CODES = {
  LIVING_CARD_DUPLICATE_SLUG: 'LIVING_CARD_DUPLICATE_SLUG',
  LIVING_CARD_CHARACTER_MISSING: 'LIVING_CARD_CHARACTER_MISSING',
  LIVING_CARD_SCENE_MISSING: 'LIVING_CARD_SCENE_MISSING',
  LIVING_CARD_FLAG_MISSING: 'LIVING_CARD_FLAG_MISSING',
  LIVING_CARD_GATE_UNSATISFIABLE: 'LIVING_CARD_GATE_UNSATISFIABLE',
  LIVING_CARD_GATE_UNDECIDABLE: 'LIVING_CARD_GATE_UNDECIDABLE',
  LIVING_CARD_NO_RECONCILIATION: 'LIVING_CARD_NO_RECONCILIATION',
  LIVING_ENDING_DUPLICATE_ID: 'LIVING_ENDING_DUPLICATE_ID',
  LIVING_ENDING_CHARACTER_MISSING: 'LIVING_ENDING_CHARACTER_MISSING',
  LIVING_ENDING_SEASON_MISSING: 'LIVING_ENDING_SEASON_MISSING',
  LIVING_ENDING_FLAG_MISSING: 'LIVING_ENDING_FLAG_MISSING',
  LIVING_ENDING_GATE_UNSATISFIABLE: 'LIVING_ENDING_GATE_UNSATISFIABLE',
  LIVING_ENDING_GATE_UNDECIDABLE: 'LIVING_ENDING_GATE_UNDECIDABLE',
  LIVING_SEASON_DUPLICATE_SLUG: 'LIVING_SEASON_DUPLICATE_SLUG',
} as const;

export type LivingIssueCode = (typeof LIVING_ISSUE_CODES)[keyof typeof LIVING_ISSUE_CODES];
export type LivingIssue = ValidationIssue<LivingIssueCode>;
export type LivingValidationResult = ValidationResult<LivingIssueCode>;

export type LivingContentLookup = Pick<ContentLookup, 'characters'> & {
  scenes(slugs: readonly string[]): Promise<ReadonlySet<string>>;
  flags?(slugs: readonly string[]): Promise<ReadonlySet<string>>;
};

export interface LivingValidationInput {
  cards: readonly EventCard[];
  endings: readonly Ending[];
  seasons: readonly Season[];
}

type GateCheckResult =
  | { status: 'ok' }
  | { status: 'unsatisfiable'; reason: string }
  | { status: 'undecidable'; vars: number };

function checkGateSatisfiability(gate: RelationshipGate): GateCheckResult {
  if (gate.axes) {
    for (const axis of RELATIONSHIP_AXES) {
      const b = gate.axes[axis];
      if (!b) continue;
      const range = RELATIONSHIP_AXIS_RANGES[axis];
      if (b.min !== undefined && b.max !== undefined && b.min > b.max) {
        return { status: 'unsatisfiable', reason: `axis '${axis}' has min (${b.min}) > max (${b.max})` };
      }
      if (b.min !== undefined && b.min > range.max) {
        return { status: 'unsatisfiable', reason: `axis '${axis}' min (${b.min}) exceeds max bound ${range.max}` };
      }
      if (b.max !== undefined && b.max < range.min) {
        return { status: 'unsatisfiable', reason: `axis '${axis}' max (${b.max}) is below min bound ${range.min}` };
      }
    }
  }
  if (gate.posture && gate.posture.length === 0) return { status: 'unsatisfiable', reason: 'posture list is empty' };
  if (gate.status && gate.status.length === 0) return { status: 'unsatisfiable', reason: 'status list is empty' };
  if (gate.timeOfDay && gate.timeOfDay.length === 0) return { status: 'unsatisfiable', reason: 'timeOfDay list is empty' };
  if (gate.when) {
    const sat = coSatisfiable(gate.when, TRUE);
    if (sat.result === false) return { status: 'unsatisfiable', reason: 'flag condition is unsatisfiable' };
    if (sat.result === 'unknown') return { status: 'undecidable', vars: sat.vars };
  }
  return { status: 'ok' };
}

export async function validateLivingContent(
  input: LivingValidationInput,
  lookup: LivingContentLookup,
): Promise<LivingValidationResult> {
  const issues: LivingIssue[] = [];
  const add = (code: LivingIssueCode, path: string, message: string, severity: IssueSeverity = 'error') =>
    issues.push({ code, path, message, severity });

  const seasonSlugs = new Set<string>();
  input.seasons.forEach((s, i) => {
    if (seasonSlugs.has(s.slug)) {
      add('LIVING_SEASON_DUPLICATE_SLUG', `seasons[${i}].slug`, `duplicate season slug '${s.slug}'`);
    }
    seasonSlugs.add(s.slug);
  });

  const charCandidates = new Set<string>();
  const sceneCandidates = new Set<string>();
  const flagCandidates = new Set<string>();
  for (const c of input.cards) {
    if (c.character) charCandidates.add(c.character);
    sceneCandidates.add(c.scene_slug);
    if (c.gate.when) for (const f of extractFlagSlugs(c.gate.when)) flagCandidates.add(f);
  }
  for (const e of input.endings) {
    charCandidates.add(e.character);
    if (e.gate.when) for (const f of extractFlagSlugs(e.gate.when)) flagCandidates.add(f);
  }

  const knownChars = charCandidates.size > 0 ? await lookup.characters([...charCandidates]) : new Set<string>();
  const knownScenes = sceneCandidates.size > 0 ? await lookup.scenes([...sceneCandidates]) : new Set<string>();
  const knownFlags =
    lookup.flags && flagCandidates.size > 0 ? await lookup.flags([...flagCandidates]) : undefined;

  const cardSlugs = new Set<string>();
  const conflictChars = new Set<string>();
  const reconcileChars = new Set<string>();

  input.cards.forEach((c, i) => {
    if (cardSlugs.has(c.slug)) {
      add('LIVING_CARD_DUPLICATE_SLUG', `cards[${i}].slug`, `duplicate card slug '${c.slug}'`);
    }
    cardSlugs.add(c.slug);
    if (c.character && !knownChars.has(c.character)) {
      add('LIVING_CARD_CHARACTER_MISSING', `cards[${i}].character`, `character '${c.character}' does not exist`);
    }
    if (!knownScenes.has(c.scene_slug)) {
      add('LIVING_CARD_SCENE_MISSING', `cards[${i}].scene_slug`, `scene '${c.scene_slug}' does not exist`);
    }
    if (knownFlags && c.gate.when) {
      for (const slug of extractFlagSlugs(c.gate.when)) {
        if (!knownFlags.has(slug)) {
          add('LIVING_CARD_FLAG_MISSING', `cards[${i}].gate.when`, `unknown flag '${slug}'`);
        }
      }
    }
    const sat = checkGateSatisfiability(c.gate);
    if (sat.status === 'unsatisfiable') {
      add('LIVING_CARD_GATE_UNSATISFIABLE', `cards[${i}].gate`, `gate is unsatisfiable: ${sat.reason}`);
    } else if (sat.status === 'undecidable') {
      add('LIVING_CARD_GATE_UNDECIDABLE', `cards[${i}].gate.when`, `flag condition has ${sat.vars} vars (> limit); satisfiability not checked`, 'hint');
    }
    if (c.character) {
      if (c.category === 'conflict') conflictChars.add(c.character);
      if (c.category === 'reconciliation') reconcileChars.add(c.character);
    }
  });

  for (const ch of [...conflictChars].sort()) {
    if (!reconcileChars.has(ch)) {
      add(
        'LIVING_CARD_NO_RECONCILIATION',
        `character:${ch}`,
        `character '${ch}' has conflict cards but no reconciliation card`,
        'warning',
      );
    }
  }

  const endingKeys = new Set<string>();
  input.endings.forEach((e, i) => {
    const key = `${e.character}:${e.id}`;
    if (endingKeys.has(key)) {
      add('LIVING_ENDING_DUPLICATE_ID', `endings[${i}].id`, `duplicate ending '${e.id}' for '${e.character}'`);
    }
    endingKeys.add(key);
    if (!knownChars.has(e.character)) {
      add('LIVING_ENDING_CHARACTER_MISSING', `endings[${i}].character`, `character '${e.character}' does not exist`);
    }
    if (e.season && !seasonSlugs.has(e.season)) {
      add('LIVING_ENDING_SEASON_MISSING', `endings[${i}].season`, `season '${e.season}' does not exist`);
    }
    if (knownFlags && e.gate.when) {
      for (const slug of extractFlagSlugs(e.gate.when)) {
        if (!knownFlags.has(slug)) {
          add('LIVING_ENDING_FLAG_MISSING', `endings[${i}].gate.when`, `unknown flag '${slug}'`);
        }
      }
    }
    const sat = checkGateSatisfiability(e.gate);
    if (sat.status === 'unsatisfiable') {
      add('LIVING_ENDING_GATE_UNSATISFIABLE', `endings[${i}].gate`, `gate is unsatisfiable: ${sat.reason}`);
    } else if (sat.status === 'undecidable') {
      add('LIVING_ENDING_GATE_UNDECIDABLE', `endings[${i}].gate.when`, `flag condition has ${sat.vars} vars (> limit); satisfiability not checked`, 'hint');
    }
  });

  return createValidationResult(issues);
}
