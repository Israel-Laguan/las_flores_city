// api/runtime/src/effects/decay.ts
// #165: neglect decay. Ported from server/src/workers/RelationshipDecayWorker.ts computeCanonicalRelationshipDecay
// (dailyVibe omitted: it is a string label in runtime.relationships, not a number).
import type { Relationship } from './ports.js';

const MAX_DECAY_DAYS = 30;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** Returns the decayed relationship, or undefined when nothing changes (never met, or already decayed today). */
export function decayRelationship(r: Relationship, currentDay: number): Relationship | undefined {
  if (r.lastEncounterDay === null) return undefined;
  const ref = Math.max(r.lastEncounterDay, r.lastDecayDay ?? r.lastEncounterDay);
  const days = Math.min(MAX_DECAY_DAYS, currentDay - ref);
  if (days <= 0) return undefined;
  return {
    ...r,
    trust: clamp(r.trust - 2 * days, -100, 100),
    familiarity: clamp(r.familiarity - days, 0, 100),
    tension: clamp(r.tension + days, 0, 100),
    lastDecayDay: currentDay,
  };
}
