// api/contracts/src/asset/look.ts
// SC-804 / SC-806-adjacent: look + LookVariant model. Identity is (owner, look, variant); the
// content hash is the VERSION, never the identity, and a URL is a derived read model.
// Named `LookVariant` (not AssetVariant) to avoid confusion with shared's admin AssetVariantSchema.

import { isValidSlug } from '../scene/slug.js';
import { createValidationResult, issuePath, type ValidationIssue, type ValidationResult } from '../validation/issue.js';

/** Content tier. Distinct from the #172 RFC's `CharacterTier` (named | generic). */
export const CONTENT_TIERS = ['named', 'cameo', 'mob'] as const;
export type ContentTier = (typeof CONTENT_TIERS)[number];

export const LOOK_OWNER_KINDS = ['character', 'mob_pool'] as const;
export type LookOwnerKind = (typeof LOOK_OWNER_KINDS)[number];

/** The variant every look must provide for a named character; all others are optional. */
export const BASE_VARIANT = 'default';
/** The look every named/cameo character must provide. Separate from BASE_VARIANT: different slug spaces. */
export const BASE_LOOK = 'default';

export interface LookVariant {
  /** `default` or an expression tag (e.g. `angry`). Slug-valid. */
  variant: string;
  /** Lowercase-hex SHA-256 of the asset bytes — the version. */
  content_hash: string;
}

export interface Look {
  owner_kind: LookOwnerKind;
  owner_slug: string;
  /** Look slug within the owner (e.g. `default`, `winter`). */
  look: string;
  variants: LookVariant[];
}

export const LOOK_ISSUE_CODES = {
  LOOK_NOT_OBJECT: 'LOOK_NOT_OBJECT',
  LOOK_OWNER_INVALID: 'LOOK_OWNER_INVALID',
  LOOK_SLUG_INVALID: 'LOOK_SLUG_INVALID',
  LOOK_FIELD_UNKNOWN: 'LOOK_FIELD_UNKNOWN',
  LOOK_VARIANT_INVALID: 'LOOK_VARIANT_INVALID',
  LOOK_VARIANT_DUPLICATE: 'LOOK_VARIANT_DUPLICATE',
  LOOK_HASH_INVALID: 'LOOK_HASH_INVALID',
} as const;
export type LookIssueCode = (typeof LOOK_ISSUE_CODES)[keyof typeof LOOK_ISSUE_CODES];

const SHA256_HEX = /^[0-9a-f]{64}$/;
const LOOK_KEYS = new Set(['owner_kind', 'owner_slug', 'look', 'variants']);
const VARIANT_KEYS = new Set(['variant', 'content_hash']);

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const err = (code: LookIssueCode, path: string, message: string): ValidationIssue<LookIssueCode> => ({
  code,
  path,
  message,
  severity: 'error',
});

/** Stable identity key `(owner, look, variant)`; the hash is deliberately absent. */
export function lookVariantKey(look: Pick<Look, 'owner_kind' | 'owner_slug' | 'look'>, variant: string): string {
  return JSON.stringify([look.owner_kind, look.owner_slug, look.look, variant]);
}

/** Validates a Look: strict keys, slug-valid ids, unique variants, hex-SHA256 hashes. */
export function validateLook(raw: unknown, path = ''): ValidationResult<LookIssueCode> {
  if (!isPlainObject(raw)) return createValidationResult([err('LOOK_NOT_OBJECT', path, 'look must be an object')]);
  const at = (...p: Array<string | number>) => issuePath(...(path ? [path, ...p] : p));
  const issues: ValidationIssue<LookIssueCode>[] = [];
  for (const k of Object.keys(raw)) {
    if (!LOOK_KEYS.has(k)) issues.push(err('LOOK_FIELD_UNKNOWN', at(k), `unknown field '${k}'`));
  }
  if (!(LOOK_OWNER_KINDS as readonly unknown[]).includes(raw.owner_kind)) {
    issues.push(err('LOOK_OWNER_INVALID', at('owner_kind'), `owner_kind must be one of ${LOOK_OWNER_KINDS.join(', ')}`));
  }
  if (!isValidSlug(raw.owner_slug)) issues.push(err('LOOK_OWNER_INVALID', at('owner_slug'), 'owner_slug must be a valid slug'));
  if (!isValidSlug(raw.look)) issues.push(err('LOOK_SLUG_INVALID', at('look'), 'look must be a valid slug'));
  if (!Array.isArray(raw.variants)) {
    issues.push(err('LOOK_VARIANT_INVALID', at('variants'), 'variants must be an array'));
    return createValidationResult(issues);
  }
  if (raw.variants.length === 0) issues.push(err('LOOK_VARIANT_INVALID', at('variants'), 'variants must not be empty'));
  const seen = new Set<unknown>();
  raw.variants.forEach((v, i) => {
    if (!isPlainObject(v)) {
      issues.push(err('LOOK_VARIANT_INVALID', at('variants', i), 'variant must be an object'));
      return;
    }
    for (const k of Object.keys(v)) {
      if (!VARIANT_KEYS.has(k)) issues.push(err('LOOK_FIELD_UNKNOWN', at('variants', i, k), `unknown field '${k}'`));
    }
    if (!isValidSlug(v.variant)) issues.push(err('LOOK_VARIANT_INVALID', at('variants', i, 'variant'), 'variant must be a valid slug'));
    else if (seen.has(v.variant)) issues.push(err('LOOK_VARIANT_DUPLICATE', at('variants', i, 'variant'), `duplicate variant '${v.variant}'`));
    else seen.add(v.variant);
    if (typeof v.content_hash !== 'string' || !SHA256_HEX.test(v.content_hash)) {
      issues.push(err('LOOK_HASH_INVALID', at('variants', i, 'content_hash'), 'content_hash must be lowercase-hex SHA-256'));
    }
  });
  return createValidationResult(issues);
}
