import { describe, expect, test } from '@jest/globals';
import { applyMiss, isOverdue } from './commitments.js';
import type { Commitment, Relationship } from './ports.js';

const c: Commitment = { gameId: 'g', commitmentId: 'k', characterId: 'c', deadlineDay: 5, sceneId: null, status: 'PENDING', onMissEffects: [{ tension: 5 }] };
const rel = { gameId: 'g', characterId: 'c', tension: 10, memory: [] } as unknown as Relationship;

describe('commitments', () => {
  test('overdue only after the deadline day', () => {
    expect(isOverdue(c, 5)).toBe(false);
    expect(isOverdue(c, 6)).toBe(true);
  });
  test('miss spikes tension, adds broken_promise memory and an inbox event', () => {
    const { relationship, event } = applyMiss(c, rel, 6);
    expect(relationship?.tension).toBe(25);
    expect(relationship?.memory).toEqual([{ type: 'broken_promise', commitmentId: 'k', day: 6 }]);
    expect(event).toMatchObject({ eventType: 'commitment_missed', characterId: 'c', createdDay: 6 });
  });
  test('no relationship still emits the event', () => {
    const { relationship, event } = applyMiss(c, undefined, 6);
    expect(relationship).toBeUndefined();
    expect(event).toMatchObject({ eventType: 'commitment_missed', characterId: 'c', gameId: 'g', createdDay: 6, payload: { commitmentId: 'k', deadlineDay: 5 } });
  });
  test('tension is clamped to 0..100 even with a negative on-miss adjustment', () => {
    expect(applyMiss({ ...c, onMissEffects: [{ tension: -50 }] }, rel, 6).relationship?.tension).toBe(0);
    expect(applyMiss({ ...c, onMissEffects: [{ tension: 500 }] }, rel, 6).relationship?.tension).toBe(100);
  });
});
