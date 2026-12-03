import { describe, expect, it } from '@jest/globals';
import {
  castIdempotencyKey,
  isCastStale,
  validateCastAssignment,
  validateStoryTemplateSlot,
} from './character-casting.js';

describe('character-casting (#172 System B)', () => {
  it('validates a story template slot with RelationshipGate eligibility', () => {
    const res = validateStoryTemplateSlot({
      slot_id: 'fixer_contact',
      role_tag: 'gang_miniboss',
      tier: 'named',
      eligibility: {
        status: ['ACQUAINTANCE', 'FRIEND'],
        axes: { trust: { min: 10 } },
      },
    });
    expect(res.valid).toBe(true);
  });

  it('rejects invalid tier and malformed eligibility gate', () => {
    const res = validateStoryTemplateSlot({
      slot_id: 'fixer_contact',
      role_tag: 'gang_miniboss',
      tier: 'legendary',
      eligibility: { axes: { unknown_axis: { min: 0 } } },
    });
    expect(res.valid).toBe(false);
    expect(res.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['CAST_TIER_INVALID', 'CAST_GATE_INVALID']),
    );
  });

  it('validates cast assignments, idempotency keys, and template staleness', () => {
    const assignment = {
      player_id: 'player-123',
      mission_id: 'heist_alpha',
      slot_id: 'fixer_contact',
      character_id: 'elena',
      template_version: 2,
      cast_at: '2026-12-03T00:00:00.000Z',
    };
    expect(validateCastAssignment(assignment).valid).toBe(true);
    expect(castIdempotencyKey('player-123', 'heist_alpha', 'fixer_contact')).toBe(
      'player-123:heist_alpha:fixer_contact',
    );
    expect(isCastStale(assignment, 2)).toBe(false);
    expect(isCastStale(assignment, 3)).toBe(true);
  });
});
