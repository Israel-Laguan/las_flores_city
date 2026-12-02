import { describe, expect, test } from '@jest/globals';
import { decayRelationship } from './decay.js';
import type { Relationship } from './ports.js';

const rel = (o: Partial<Relationship> = {}): Relationship => ({
  gameId: 'g', characterId: 'c', trust: 10, familiarity: 5, alignment: 0, tension: 0, debt: 0, visibility: 0, status: 'KNOWN',
  posture: null, dailyVibe: null, memory: [], flags: {}, lastEncounterDay: 1, lastDecayDay: null, ...o,
});

describe('decayRelationship', () => {
  test('decays per neglected day and records lastDecayDay', () => {
    const r = decayRelationship(rel(), 4)!;
    expect([r.trust, r.familiarity, r.tension, r.lastDecayDay]).toEqual([4, 2, 3, 4]);
  });
  test('floors and caps', () => {
    const r = decayRelationship(rel({ trust: -99, familiarity: 1, tension: 99 }), 100)!;
    expect([r.trust, r.familiarity, r.tension]).toEqual([-100, 0, 100]);
  });
  test('decay is capped at 30 days (unsaturated values)', () => {
    const r = decayRelationship(rel({ trust: 100, familiarity: 100, tension: 0, lastEncounterDay: 1 }), 500)!;
    expect([r.trust, r.familiarity, r.tension]).toEqual([40, 70, 30]);
  });
  test('idempotent within a day; null encounter is a no-op', () => {
    expect(decayRelationship(rel({ lastDecayDay: 4 }), 4)).toBeUndefined();
    expect(decayRelationship(rel({ lastEncounterDay: null }), 9)).toBeUndefined();
  });
});
