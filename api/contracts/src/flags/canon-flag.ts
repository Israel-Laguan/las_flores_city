// api/contracts/src/flags/canon-flag.ts
// Flags derived from a player's canon runs. They are computed when a run's flags are read and never stored, so the
// `canon_` prefix is reserved: content may test these flags but nothing may write or declare one.
import { InvalidFlagSlugError, validateFlagSlug } from './flag-definition.js';

export const CANON_FLAG_PREFIX = 'canon_';

export const isReservedFlagSlug = (slug: string): boolean => slug.startsWith(CANON_FLAG_PREFIX);

/** True in every run after the one that locked `heroine` to canon, e.g. `canon_camila_santander_committed`. */
export const canonCommittedFlag = (heroine: string): string => `${CANON_FLAG_PREFIX}${heroine}_committed`;

/** The heroine a derived flag is about; undefined when `slug` is not one the runtime can derive. */
export const canonFlagHeroine = (slug: string): string | undefined => /^canon_(.+)_committed$/.exec(slug)?.[1];

/** `validateFlagSlug` for writers and declarations: also refuses reserved slugs. */
export function validateWritableFlagSlug(slug: string): void {
  validateFlagSlug(slug);
  if (isReservedFlagSlug(slug)) {
    throw new InvalidFlagSlugError(slug, `the '${CANON_FLAG_PREFIX}' prefix is reserved for flags derived from canon runs`);
  }
}
