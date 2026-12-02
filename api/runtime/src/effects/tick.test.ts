import { describe, expect, test } from '@jest/globals';
import { inMemoryWorld } from './in-memory.js';
import { advanceTime, sleep } from './tick.js';
import type { Relationship } from './ports.js';

const G = 'g';
const rel: Relationship = { gameId: G, characterId: 'c', trust: 10, familiarity: 5, alignment: 0, tension: 0, debt: 0, visibility: 0, status: 'KNOWN', posture: null, dailyVibe: null, memory: [], flags: {}, lastEncounterDay: 1, lastDecayDay: null };

describe('World Tick', () => {
  test('sub-day cost only moves the time-of-day', async () => {
    const w = inMemoryWorld();
    const r = await advanceTime(w, G, 5);
    expect(r).toMatchObject({ clock: { day: 1, timeBlocks: 5 }, daysAdvanced: 0, events: [] });
  });

  test('day rollover decays neglect, misses overdue commitments, advances clocks and fills the inbox', async () => {
    const w = inMemoryWorld();
    await w.relationships.put(rel);
    await w.commitments.add({ gameId: G, commitmentId: 'k', characterId: 'c', deadlineDay: 2, sceneId: null, status: 'PENDING', onMissEffects: [] });
    await w.threads.put({ gameId: G, threadId: 't', state: 'ACTIVE', clock: 45, canInterrupt: true, metadata: { progress: { type: 'time', rate: 10 } }, updatedDay: 1 });

    const r = await advanceTime(w, G, 48 * 2); // day 1 -> 3
    expect(r.clock).toEqual({ day: 3, timeBlocks: 0 });
    expect(r.missedCommitments).toEqual(['k']);
    const [c] = await w.relationships.listForGame(G);
    expect(c).toMatchObject({ trust: 6, familiarity: 3, tension: 12, lastDecayDay: 3 }); // 2 decay days + miss spike 10
    expect(c.memory).toHaveLength(1);
    expect((await w.threads.listForGame(G))[0]).toMatchObject({ clock: 65, state: 'ESCALATING' });
    expect((await w.inbox.listUnread(G)).map((e) => e.eventType).sort()).toEqual(['commitment_missed', 'thread_escalating']);
  });

  test('commitment on its deadline day is not missed; ticking the same day twice does not double-apply', async () => {
    const w = inMemoryWorld();
    await w.relationships.put(rel);
    await w.commitments.add({ gameId: G, commitmentId: 'k', characterId: 'c', deadlineDay: 2, sceneId: null, status: 'PENDING', onMissEffects: [] });
    expect((await advanceTime(w, G, 48)).missedCommitments).toEqual([]);
    await advanceTime(w, G, 48); // day 3 -> missed
    const once = await w.inbox.listUnread(G);
    const relOnce = await w.relationships.listForGame(G);
    await advanceTime(w, G, 1);
    expect(await w.inbox.listUnread(G)).toEqual(once);
    expect(await w.relationships.listForGame(G)).toEqual(relOnce);
  });

  test('sleep goes to the start of the next day; negative cost is rejected', async () => {
    const w = inMemoryWorld();
    await advanceTime(w, G, 7);
    expect((await sleep(w, G)).clock).toEqual({ day: 2, timeBlocks: 0 });
    await expect(advanceTime(w, G, -1)).rejects.toThrow(RangeError);
    for (const blocksPerDay of [0, -1, 1.5, NaN, Infinity]) await expect(advanceTime(w, G, 1, { blocksPerDay })).rejects.toThrow(RangeError);
  });
});
