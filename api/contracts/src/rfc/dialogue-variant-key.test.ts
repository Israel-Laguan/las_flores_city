import { describe, expect, it } from '@jest/globals';
import {
  buildDialogueVariantKey,
  CastAwareVariantError,
  quantizeAxisTier,
} from './dialogue-variant-key.js';

describe('dialogue-variant-key (#172 System A)', () => {
  it('quantizes unsigned (0..100) and signed (-100..100) axes into 5 buckets', () => {
    expect(quantizeAxisTier('familiarity', 0)).toBe(0);
    expect(quantizeAxisTier('familiarity', 19)).toBe(0);
    expect(quantizeAxisTier('familiarity', 20)).toBe(1);
    expect(quantizeAxisTier('familiarity', 100)).toBe(4);
    expect(quantizeAxisTier('familiarity', 999)).toBe(4);

    expect(quantizeAxisTier('alignment', -100)).toBe(0);
    expect(quantizeAxisTier('alignment', 0)).toBe(2);
    expect(quantizeAxisTier('alignment', 100)).toBe(4);
  });

  it('collapses undeclared axes to wildcard and produces deterministic keys', () => {
    const a = buildDialogueVariantKey({
      status: 'ACQUAINTANCE',
      activeAxes: ['familiarity', 'debt'],
      axisValues: { debt: 50, familiarity: 25, trust: 90 },
    });
    const b = buildDialogueVariantKey({
      status: 'acquaintance',
      activeAxes: ['debt', 'familiarity'],
      axisValues: { debt: 50, familiarity: 25, trust: -50 },
    });
    expect(a).toBe(b);
    expect(a).toContain('debt:2');
    expect(a).toContain('familiarity:1');
    expect(a).toContain('trust:*');
  });

  it('enforces cast-aware guard on named contextual variants', () => {
    expect(() =>
      buildDialogueVariantKey({
        status: 'friend',
        activeAxes: ['trust'],
        axisValues: { trust: 60 },
        tier: 'named',
        contextual: { timeOfDay: 'night' },
      }),
    ).toThrow(CastAwareVariantError);

    expect(() =>
      buildDialogueVariantKey({
        status: 'friend',
        activeAxes: ['trust'],
        axisValues: { trust: 60 },
        tier: 'generic',
        contextual: { timeOfDay: 'night' },
      }),
    ).toThrow(CastAwareVariantError);

    expect(
      buildDialogueVariantKey({
        status: 'friend',
        activeAxes: ['trust'],
        axisValues: { trust: 60 },
        tier: 'named',
        castKey: 'elena',
        contextual: { timeOfDay: 'night' },
      }),
    ).toContain('c=elena|ctx=[timeOfDay:night]');
  });
});
