import { describe, test, expect } from '@jest/globals';
import { isRelationshipDistant, computeVibeDecay } from '@las-flores/shared';

describe('relationship decay & pacing helpers', () => {
  test('isRelationshipDistant returns false when lastInteractionDay is null', () => {
    expect(isRelationshipDistant(null, 10)).toBe(false);
  });

  test('isRelationshipDistant respects thresholdDays', () => {
    expect(isRelationshipDistant(5, 7, 3)).toBe(false);
    expect(isRelationshipDistant(5, 8, 3)).toBe(true);
    expect(isRelationshipDistant(5, 10, 3)).toBe(true);
  });

  test('computeVibeDecay decays positive and negative vibes toward 0 without crossing 0', () => {
    expect(computeVibeDecay(20, 2, 5)).toBe(10);
    expect(computeVibeDecay(8, 3, 5)).toBe(0);
    expect(computeVibeDecay(-20, 2, 5)).toBe(-10);
    expect(computeVibeDecay(-4, 2, 5)).toBe(0);
    expect(computeVibeDecay(15, 0, 5)).toBe(15);
  });
});
