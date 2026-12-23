// api/runtime/src/resolve/event-card.ts
// #166: Deterministic posture/gate-driven EventCard selection.

import { createHash } from 'node:crypto';
import {
  evaluateRelationshipGate,
  type EventCard,
  type FlagSet,
  type GateTimeOfDay,
} from '@las-flores/api-contracts';
import type { Relationship } from '../effects/ports.js';
import { relationshipSnapshot } from '../effects/relationship-delta.js';

export interface PickEventCardContext {
  gameId: string;
  day: number;
  characterId?: string;
  relationship: Relationship;
  timeOfDay: GateTimeOfDay;
  flags: FlagSet;
  lastPlayedDayByCard?: ReadonlyMap<string, number>;
}

/** Deterministic 256-bit unsigned hash from SHA-256. */
const HASH_SPACE = 1n << 256n;
function hash256(input: string): bigint {
  return BigInt(`0x${createHash('sha256').update(input).digest('hex')}`);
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
      return evaluateRelationshipGate(card.gate, relationshipSnapshot(ctx.relationship), ctx.timeOfDay, ctx.flags);
    })
    .sort((a, b) => cmp(a.slug, b.slug));

  if (eligible.length === 0) return undefined;

  let totalWeight = 0n;
  for (const c of eligible) {
    if (!Number.isSafeInteger(c.weight) || c.weight < 1) {
      throw new Error(`pickEventCard: card '${c.slug}' weight must be a positive safe integer`);
    }
    totalWeight += BigInt(c.weight);
  }
  if (totalWeight > HASH_SPACE) {
    throw new Error('pickEventCard: eligible card weights exceed 2^256 hash range');
  }
  const seed = `${ctx.gameId}|${ctx.day}|${charId}`;
  let target = hash256(seed) % totalWeight;

  for (const card of eligible) {
    const w = BigInt(card.weight);
    if (target < w) return card;
    target -= w;
  }
  throw new Error('pickEventCard: unreachable weighted selection state');
}
