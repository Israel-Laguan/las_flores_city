// api/runtime/src/effects/commitments.ts
// #165: a PENDING commitment is missed when currentDay > deadlineDay (NOT >=: the deadline day itself is still on time).
import type { Commitment, NewInboxEvent, Relationship } from './ports.js';

export const isOverdue = (c: Commitment, currentDay: number): boolean => c.deadlineDay < currentDay;

/**
 * Applies a missed commitment: a `broken_promise` memory and a tension spike on the character's relationship
 * (if any), plus one inbox event. `onMissEffects` entries of `{ tension: n }` add to the spike.
 */
export function applyMiss(c: Commitment, rel: Relationship | undefined, currentDay: number): { relationship?: Relationship; event: NewInboxEvent } {
  const extra = c.onMissEffects.reduce<number>((sum, e) => sum + (typeof (e as { tension?: unknown })?.tension === 'number' ? (e as { tension: number }).tension : 0), 0);
  const relationship = rel && {
    ...rel,
    tension: Math.max(0, Math.min(100, rel.tension + 10 + extra)),
    memory: [...rel.memory, { type: 'broken_promise', commitmentId: c.commitmentId, day: currentDay }],
  };
  return {
    relationship,
    event: { gameId: c.gameId, characterId: c.characterId, eventType: 'commitment_missed', payload: { commitmentId: c.commitmentId, deadlineDay: c.deadlineDay }, createdDay: currentDay },
  };
}
