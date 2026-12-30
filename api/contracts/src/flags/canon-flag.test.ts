import { describe, expect, test } from '@jest/globals';
import { validateEffects } from '../dialogue/dialogue-effects.js';
import type { ValidationIssue } from '../validation/issue.js';
import { canonCommittedFlag, canonFlagHeroine, validateWritableFlagSlug } from './canon-flag.js';
import { InvalidFlagSlugError, validateFlagSlug } from './flag-definition.js';

describe('canon flags', () => {
  test('name round-trips; only derivable names map to a heroine', () => {
    expect(canonCommittedFlag('camila_santander')).toBe('canon_camila_santander_committed');
    expect(canonFlagHeroine('canon_camila_santander_committed')).toBe('camila_santander');
    expect(canonFlagHeroine('canon_camila_santander')).toBeUndefined();
    expect(canonFlagHeroine('met_camila')).toBeUndefined();
  });

  test('the prefix can be read but not written', () => {
    expect(() => validateFlagSlug('canon_x_committed')).not.toThrow();
    expect(() => validateWritableFlagSlug('canon_x_committed')).toThrow(InvalidFlagSlugError);
    expect(() => validateWritableFlagSlug('canonical')).not.toThrow();
  });

  test.each([true, false])('a dialogue effect cannot set one to %s', (value) => {
    const issues: ValidationIssue[] = [];
    validateEffects({ flag_set: { canon_x_committed: value } }, 'e', issues);
    expect(issues.map((i) => i.path)).toEqual(['e.flag_set.canon_x_committed']);
  });
});
