// api/runtime/src/effects/clocks.ts
// #165: story-thread clocks, 0..100. Progress type lives in thread.metadata.progress:
//   { type: 'time', rate }                          +rate per elapsed day
//   { type: 'relationship', rate, characterId, minTension? }   +rate/day while that character's tension >= minTension (default 50)
//   { type: 'condition', rate, met }                +rate/day while `met` is true (caller pre-evaluates the condition)
//   { type: 'faction', rate, pressure }             +rate*pressure/day
// metadata.collidesWith: string[] thread ids. Two colliding threads both ESCALATING+ each get +COLLISION_BONUS.
import type { Relationship, StoryThread, ThreadState } from './ports.js';

export const COLLISION_BONUS = 10;
const LIVE: ThreadState[] = ['ACTIVE', 'ESCALATING', 'CRITICAL'];
const HOT: ThreadState[] = ['ESCALATING', 'CRITICAL'];

interface Progress { type?: string; rate?: number; characterId?: string; minTension?: number; met?: boolean; pressure?: number }
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export function stateForClock(clock: number): ThreadState {
  return clock >= 100 ? 'FAILED' : clock >= 80 ? 'CRITICAL' : clock >= 50 ? 'ESCALATING' : 'ACTIVE';
}

function delta(t: StoryThread, days: number, rels: Map<string, Relationship>, dailyRels?: Map<string, Relationship>[]): number {
  const p = (t.metadata.progress ?? {}) as Progress;
  const rate = num(p.rate);
  // shortcut: fractional progress is rounded per tick because runtime.story_threads.clock is INTEGER; upgrade if authors need sub-1 rates.
  if (p.type === 'relationship' && dailyRels) return Math.round(dailyRels.reduce((sum, day) => sum + raw(p, rate, 1, day), 0));
  return Math.round(raw(p, rate, days, rels));
}

function raw(p: Progress, rate: number, days: number, rels: Map<string, Relationship>): number {
  switch (p.type) {
    case 'time': return rate * days;
    case 'relationship': return (rels.get(p.characterId ?? '')?.tension ?? 0) >= num(p.minTension, 50) ? rate * days : 0;
    case 'condition': return p.met === true ? rate * days : 0;
    case 'faction': return rate * num(p.pressure) * days;
    default: return 0;
  }
}

/** Advances every live thread by `days`; returns the updated threads that changed (DORMANT/RESOLVED/FAILED never move). */
export function advanceClocks(threads: StoryThread[], rels: Relationship[], days: number, today: number, dailyRels?: Relationship[][]): StoryThread[] {
  if (days <= 0) return [];
  const byChar = new Map(rels.map((r) => [r.characterId, r]));
  const dailyByChar = dailyRels?.map((day) => new Map(day.map((r) => [r.characterId, r])));
  const gains = new Map(threads.filter((t) => LIVE.includes(t.state)).map((t) => [t.threadId, delta(t, days, byChar, dailyByChar)]));
  const hot = new Set(threads.filter((t) => HOT.includes(t.state)).map((t) => t.threadId));
  // A collision is symmetric: either side declaring the link is enough, and BOTH hot threads get the bonus.
  const colliding = new Set<string>();
  for (const t of threads) {
    if (!hot.has(t.threadId)) continue;
    const others = Array.isArray(t.metadata.collidesWith) ? (t.metadata.collidesWith as string[]) : [];
    for (const o of others) if (hot.has(o)) { colliding.add(t.threadId); colliding.add(o); }
  }
  for (const id of colliding) gains.set(id, (gains.get(id) ?? 0) + COLLISION_BONUS);
  const changed: StoryThread[] = [];
  for (const t of threads) {
    const gain = gains.get(t.threadId) ?? 0;
    if (gain <= 0) continue;
    const clock = Math.min(100, t.clock + gain);
    changed.push({ ...t, clock, state: stateForClock(clock), updatedDay: today });
  }
  return changed;
}
