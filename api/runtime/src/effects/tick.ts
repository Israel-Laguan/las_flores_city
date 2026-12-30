// api/runtime/src/effects/tick.ts
// #165: the World Tick. Deterministic over injected ports (no Date/random): same stores + same input => same result.
// Order: clock -> decay -> commitments -> story clocks -> inbox. Atomicity is the caller's job (db adapter runs a tick in one tx).
import { advanceClocks } from './clocks.js';
import { applyMiss, isOverdue } from './commitments.js';
import { decayRelationship } from './decay.js';
import { interruptingThreads, threadEvents } from './inbox.js';
import type { NewInboxEvent, Relationship, StoryThread, WorldClock, WorldPorts } from './ports.js';

// A 24h cycle is 48 blocks of 30 min (client/src/utils/time.ts). `WorldClock.timeBlocks` counts blocks USED today, 0..48:
// 48 is a day with no time left, which only `sleep` ends. The legacy API and the client count blocks remaining;
// `remainingBlocks` is the one conversion.
export const DEFAULT_BLOCKS_PER_DAY = 48;
export const remainingBlocks = (clock: WorldClock): number => DEFAULT_BLOCKS_PER_DAY - clock.timeBlocks;
/** Bound per-tick daily processing; callers can split longer advances into multiple ticks. */
export const MAX_DAYS_PER_TICK = 365;

export interface TickOptions { blocksPerDay?: number }
export interface TickResult { clock: WorldClock; daysAdvanced: number; missedCommitments: string[]; events: NewInboxEvent[]; interruptingThreads?: StoryThread[] }

/** Spends time inside the current day. Undefined, and nothing written, when less than `tbCost` is left of it. */
export async function spendTime(ports: Pick<WorldPorts, 'clock'>, gameId: string, tbCost: number): Promise<WorldClock | undefined> {
  if (!Number.isSafeInteger(tbCost) || tbCost < 0) throw new RangeError(`tbCost must be a non-negative safe integer, got ${tbCost}`);
  const prev = await ports.clock.get(gameId);
  if (tbCost > remainingBlocks(prev)) return undefined;
  const clock: WorldClock = { day: prev.day, timeBlocks: prev.timeBlocks + tbCost };
  if (tbCost > 0) await ports.clock.set(gameId, clock);
  return clock;
}

/** Moves the clock by any number of blocks, rolling over days. Gameplay uses `spendTime` and `sleep`. */
export async function advanceTime(ports: WorldPorts, gameId: string, tbCost: number, opts: TickOptions = {}): Promise<TickResult> {
  if (!Number.isSafeInteger(tbCost) || tbCost < 0) throw new RangeError(`tbCost must be a non-negative safe integer, got ${tbCost}`);
  const bpd = opts.blocksPerDay ?? DEFAULT_BLOCKS_PER_DAY;
  if (!Number.isSafeInteger(bpd) || bpd < 1) throw new RangeError(`blocksPerDay must be a positive safe integer, got ${bpd}`);
  const prev = await ports.clock.get(gameId);
  const total = prev.timeBlocks + tbCost;
  const daysAdvanced = Math.floor(total / bpd);
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(prev.day + daysAdvanced) || daysAdvanced > MAX_DAYS_PER_TICK) throw new RangeError(`tick exceeds the ${MAX_DAYS_PER_TICK}-day limit or safe integer range`);
  const clock: WorldClock = { day: prev.day + daysAdvanced, timeBlocks: total % bpd };
  await ports.clock.set(gameId, clock);
  const events: NewInboxEvent[] = [];
  const missedCommitments: string[] = [];
  if (daysAdvanced === 0) return { clock, daysAdvanced, missedCommitments, events };

  let rels = await ports.relationships.listForGame(gameId);
  const putRel = async (r: (typeof rels)[number]): Promise<void> => { rels = rels.map((x) => (x.characterId === r.characterId ? r : x)); await ports.relationships.put(r); };

  const dailyRels: Relationship[][] = [];
  const decayedIds = new Set<string>();
  // Match decayRelationship's maximum of 30 neglected days per tick, including any existing backlog.
  const decayLimits = new Map(rels.filter((r) => r.lastEncounterDay !== null).map((r) => [r.characterId, Math.max(r.lastEncounterDay!, r.lastDecayDay ?? r.lastEncounterDay!) + 30]));
  const pending = await ports.commitments.listPending(gameId);
  for (let day = prev.day + 1; day <= clock.day; day++) {
    for (const r of rels) {
      const limit = decayLimits.get(r.characterId);
      const decayed = limit === undefined ? undefined : decayRelationship(r, Math.min(day, limit));
      if (decayed) { decayedIds.add(r.characterId); await putRel(decayed); }
    }
    for (const c of pending) {
      if (!isOverdue(c, day) || !(await ports.commitments.resolve(gameId, c.commitmentId, 'MISSED'))) continue;
      const { relationship, event } = applyMiss(c, rels.find((r) => r.characterId === c.characterId), day);
      if (relationship) await putRel(relationship);
      missedCommitments.push(c.commitmentId);
      events.push(event);
    }
    dailyRels.push(rels);
  }

  // Discard excess backlog just as a single capped decayRelationship call does.
  for (const r of rels) {
    if (decayedIds.has(r.characterId) && r.lastDecayDay !== null && r.lastDecayDay < clock.day) {
      await putRel({ ...r, lastDecayDay: clock.day });
    }
  }

  const before = await ports.threads.listForGame(gameId);
  const changed = advanceClocks(before, rels, daysAdvanced, clock.day, dailyRels);
  for (const t of changed) await ports.threads.put(t);
  events.push(...threadEvents(before, changed, clock.day));

  for (const e of events) await ports.inbox.add(e);
  return { clock, daysAdvanced, missedCommitments, events };
}

/** Sleep: jump to the start of the next day. */
export async function sleep(ports: WorldPorts, gameId: string, opts: TickOptions = {}): Promise<TickResult> {
  const bpd = opts.blocksPerDay ?? DEFAULT_BLOCKS_PER_DAY;
  const result = await advanceTime(ports, gameId, bpd - (await ports.clock.get(gameId)).timeBlocks, opts);
  return { ...result, interruptingThreads: await interruptingThreads(ports.threads, gameId) };
}
