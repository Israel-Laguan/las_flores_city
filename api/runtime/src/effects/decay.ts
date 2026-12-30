// api/runtime/src/effects/decay.ts
// #165: neglect decay, run by the tick for every day slept through. The mood that fades is the numeric `vibe` meter;
// `dailyVibe` is a label and stays as it is.
import { metersOf } from './relationship-delta.js';
import type { Relationship } from './ports.js';

const MAX_DECAY_DAYS = 30;
const VIBE_PER_DAY = 10;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** Returns the decayed relationship, or undefined when nothing changes (never met, over, or already decayed today). */
export function decayRelationship(r: Relationship, currentDay: number): Relationship | undefined {
  if (r.lastEncounterDay === null || r.status === 'ENDED') return undefined;
  const ref = Math.max(r.lastEncounterDay, r.lastDecayDay ?? r.lastEncounterDay);
  const days = Math.min(MAX_DECAY_DAYS, currentDay - ref);
  if (days <= 0) return undefined;
  const { vibe } = metersOf(r);
  return {
    ...r,
    trust: clamp(r.trust - 2 * days, -100, 100),
    familiarity: clamp(r.familiarity - days, 0, 100),
    tension: clamp(r.tension + days, 0, 100),
    ...(vibe ? { flags: { ...r.flags, meters: { ...metersOf(r), vibe: Math.sign(vibe) * Math.max(0, Math.abs(vibe) - VIBE_PER_DAY * days) } } } : {}),
    lastDecayDay: currentDay,
  };
}
