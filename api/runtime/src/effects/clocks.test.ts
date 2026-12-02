import { describe, expect, test } from '@jest/globals';
import { advanceClocks } from './clocks.js';
import type { Relationship, StoryThread } from './ports.js';

const th = (id: string, o: Partial<StoryThread> = {}): StoryThread => ({ gameId: 'g', threadId: id, state: 'ACTIVE', clock: 0, canInterrupt: false, metadata: { progress: { type: 'time', rate: 10 } }, updatedDay: 1, ...o });

describe('advanceClocks', () => {
  test('time progress scales with days, clamps at 100 and fails', () => {
    const [t] = advanceClocks([th('a', { clock: 95 })], [], 2, 3);
    expect(t).toMatchObject({ clock: 100, state: 'FAILED', updatedDay: 3 });
  });
  test('thresholds: ESCALATING at 50, CRITICAL at 80', () => {
    expect(advanceClocks([th('a', { clock: 40 })], [], 1, 2)[0].state).toBe('ESCALATING');
    expect(advanceClocks([th('a', { clock: 70 })], [], 1, 2)[0].state).toBe('CRITICAL');
  });
  test('dormant and resolved threads do not move', () => {
    expect(advanceClocks([th('a', { state: 'DORMANT' }), th('b', { state: 'RESOLVED' })], [], 5, 2)).toEqual([]);
  });
  test('relationship progress needs tension; condition needs met; faction uses pressure', () => {
    const rel = { characterId: 'c', tension: 60 } as Relationship;
    const rt = th('r', { metadata: { progress: { type: 'relationship', rate: 5, characterId: 'c' } } });
    const cond = th('c', { metadata: { progress: { type: 'condition', rate: 5, met: false } } });
    const fac = th('f', { metadata: { progress: { type: 'faction', rate: 2, pressure: 3 } } });
    const out = advanceClocks([rt, cond, fac], [rel], 1, 2);
    expect(out.map((t) => [t.threadId, t.clock])).toEqual([['r', 5], ['f', 6]]);
    expect(advanceClocks([rt], [{ ...rel, tension: 10 }], 1, 2)).toEqual([]);
  });
  test('cross-story collision gives both hot threads a bonus', () => {
    const a = th('a', { state: 'ESCALATING', clock: 50, metadata: { progress: { type: 'time', rate: 1 }, collidesWith: ['b'] } });
    const b = th('b', { state: 'CRITICAL', clock: 80, metadata: { progress: { type: 'time', rate: 1 } } }); // does NOT declare the link
    const out = advanceClocks([a, b], [], 1, 2);
    expect(out.find((t) => t.threadId === 'a')?.clock).toBe(61);
    expect(out.find((t) => t.threadId === 'b')?.clock).toBe(91);
  });
  test('no bonus when the linked thread is not hot; fractional progress is rounded', () => {
    const a = th('a', { state: 'ESCALATING', clock: 50, metadata: { progress: { type: 'time', rate: 1 }, collidesWith: ['b'] } });
    expect(advanceClocks([a, th('b')], [], 1, 2).find((t) => t.threadId === 'a')?.clock).toBe(51);
    expect(advanceClocks([th('x', { metadata: { progress: { type: 'time', rate: 1.6 } } })], [], 1, 2)[0].clock).toBe(2);
  });
});
