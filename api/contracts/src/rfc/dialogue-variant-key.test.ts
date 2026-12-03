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
    expect(quantizeAxisTier('familiarity', Number.POSITIVE_INFINITY)).toBe(4);
    expect(quantizeAxisTier('familiarity', Number.NEGATIVE_INFINITY)).toBe(0);
    expect(quantizeAxisTier('familiarity', Number.NaN)).toBe(0);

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

    expect(() =>
      buildDialogueVariantKey({
        status: 'friend',
        activeAxes: ['trust'],
        axisValues: { trust: 60 },
        tier: 'named',
        castKey: '   ',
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
    ).toBe('s=friend|a=[trust:4,familiarity:*,alignment:*,tension:*,debt:*,visibility:*]|t=named|c=elena|ctx=[timeOfDay:night]');

    const neutralMarker = buildDialogueVariantKey({
      status: 'friend',
      activeAxes: ['trust'],
      axisValues: { trust: 60 },
      tier: 'named',
      castNeutral: true,
      contextual: { timeOfDay: 'night' },
    });
    expect(neutralMarker).toBe(
      's=friend|a=[trust:4,familiarity:*,alignment:*,tension:*,debt:*,visibility:*]|t=named|cn=1|ctx=[timeOfDay:night]',
    );

    const literalNeutralCast = buildDialogueVariantKey({
      status: 'friend',
      activeAxes: ['trust'],
      axisValues: { trust: 60 },
      tier: 'named',
      castKey: 'neutral',
      contextual: { timeOfDay: 'night' },
    });
    expect(literalNeutralCast).not.toBe(neutralMarker);
    expect(literalNeutralCast).toContain('|c=neutral|');

    // Delimiter injection in castKey cannot collide with structured ctx segments
    const injected = buildDialogueVariantKey({
      status: 'friend',
      activeAxes: ['trust'],
      axisValues: { trust: 60 },
      tier: 'named',
      castKey: 'elena|ctx=[timeOfDay:night]',
    });
    expect(injected).toContain('c=elena%7Cctx%3D%5BtimeOfDay%3Anight%5D');
  });
});
