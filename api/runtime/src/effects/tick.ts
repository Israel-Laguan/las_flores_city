// api/runtime/src/effects/tick.ts
// #165: the World Tick. Deterministic over injected ports (no Date/random): same stores + same input => same result.
// Order: clock -> decay -> commitments -> story clocks -> inbox. Atomicity is the caller's job (db adapter runs a tick in one tx).
import { advanceClocks } from './clocks.js';
import { applyMiss, isOverdue } from './commitments.js';
import { decayRelationship } from './decay.js';
import { threadEvents } from './inbox.js';
import type { NewInboxEvent, WorldClock, WorldPorts } from './ports.js';

// Matches the legacy clock (client/src/utils/time.ts: a 24h cycle is 48 blocks of 30 min). NOTE: here `timeBlocks` is
// ELAPSED blocks in the current day; legacy player_states.time_blocks is REMAINING (elapsed = 48 - remaining).
export const DEFAULT_BLOCKS_PER_DAY = 48;

export interface TickOptions { blocksPerDay?: number }
export interface TickResult { clock: WorldClock; daysAdvanced: number; missedCommitments: string[]; events: NewInboxEvent[] }

export async function advanceTime(ports: WorldPorts, gameId: string, tbCost: number, opts: TickOptions = {}): Promise<TickResult> {
  if (!Number.isInteger(tbCost) || tbCost < 0) throw new RangeError(`tbCost must be a non-negative integer, got ${tbCost}`);
  const bpd = opts.blocksPerDay ?? DEFAULT_BLOCKS_PER_DAY;
  if (!Number.isInteger(bpd) || bpd < 1) throw new RangeError(`blocksPerDay must be a positive integer, got ${bpd}`);
  const prev = await ports.clock.get(gameId);
  const total = prev.timeBlocks + tbCost;
  const daysAdvanced = Math.floor(total / bpd);
  const clock: WorldClock = { day: prev.day + daysAdvanced, timeBlocks: total % bpd };
  await ports.clock.set(gameId, clock);
  const events: NewInboxEvent[] = [];
  const missedCommitments: string[] = [];
  if (daysAdvanced === 0) return { clock, daysAdvanced, missedCommitments, events };

  let rels = await ports.relationships.listForGame(gameId);
  const putRel = async (r: (typeof rels)[number]): Promise<void> => { rels = rels.map((x) => (x.characterId === r.characterId ? r : x)); await ports.relationships.put(r); };

  for (const r of rels) {
    const decayed = decayRelationship(r, clock.day);
    if (decayed) await putRel(decayed);
  }

  for (const c of await ports.commitments.listPending(gameId)) {
    if (!isOverdue(c, clock.day) || !(await ports.commitments.resolve(gameId, c.commitmentId, 'MISSED'))) continue;
    const { relationship, event } = applyMiss(c, rels.find((r) => r.characterId === c.characterId), clock.day);
    if (relationship) await putRel(relationship);
    missedCommitments.push(c.commitmentId);
    events.push(event);
  }

  const before = await ports.threads.listForGame(gameId);
  const changed = advanceClocks(before, rels, daysAdvanced, clock.day);
  for (const t of changed) await ports.threads.put(t);
  events.push(...threadEvents(before, changed, clock.day));

  for (const e of events) await ports.inbox.add(e);
  return { clock, daysAdvanced, missedCommitments, events };
}

/** Sleep: jump to the start of the next day. */
export async function sleep(ports: WorldPorts, gameId: string, opts: TickOptions = {}): Promise<TickResult> {
  const bpd = opts.blocksPerDay ?? DEFAULT_BLOCKS_PER_DAY;
  return advanceTime(ports, gameId, bpd - (await ports.clock.get(gameId)).timeBlocks, opts);
}
