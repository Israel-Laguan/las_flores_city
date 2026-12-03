// api/runtime/src/resolve/event-card.ts
// #166: Deterministic posture/gate-driven EventCard selection.

import {
  evaluateRelationshipGate,
  type EventCard,
  type FlagSet,
  type GateTimeOfDay,
} from '@las-flores/api-contracts';
import type { Relationship } from '../effects/ports.js';

export interface PickEventCardContext {
  gameId: string;
  day: number;
  characterId?: string;
  relationship: Relationship;
  timeOfDay: GateTimeOfDay;
  flags: FlagSet;
  lastPlayedDayByCard?: ReadonlyMap<string, number>;
}

/** Deterministic 32-bit FNV-1a hash (no Math.random / Date). */
function fnv1a32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Filters EventCards by character, cooldown, and RelationshipGate, then performs a
 * deterministic weighted selection seeded by `(gameId, day, characterId)`.
 */
export function pickEventCard(
  cards: readonly EventCard[],
  ctx: PickEventCardContext,
): EventCard | undefined {
  if (ctx.characterId !== undefined && ctx.characterId !== ctx.relationship.characterId) {
    throw new Error(`pickEventCard: characterId '${ctx.characterId}' does not match relationship '${ctx.relationship.characterId}'`);
  }
  const charId = ctx.relationship.characterId;
  const eligible = cards
    .filter((card) => {
      if (card.character !== undefined && card.character !== charId) return false;
      const lastDay = ctx.lastPlayedDayByCard?.get(card.slug);
      if (lastDay !== undefined && ctx.day - lastDay < card.cooldown_days) return false;
      return evaluateRelationshipGate(card.gate, ctx.relationship, ctx.timeOfDay, ctx.flags);
    })
    .sort((a, b) => cmp(a.slug, b.slug));

  if (eligible.length === 0) return undefined;

  const totalWeight = eligible.reduce((sum, c) => sum + c.weight, 0);
  if (totalWeight < 1) {
    throw new Error('pickEventCard: eligible card weights must sum to at least 1');
  }
  const seed = `${ctx.gameId}|${ctx.day}|${charId}`;
  let target = fnv1a32(seed) % totalWeight;

  for (const card of eligible) {
    if (target < card.weight) return card;
    target -= card.weight;
  }
  throw new Error('pickEventCard: unreachable weighted selection state');
}
