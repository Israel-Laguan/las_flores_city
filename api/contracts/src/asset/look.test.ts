import { lookVariantKey, validateLook } from './look.js';
import { fallbackChain, resolveLookVariant } from './fallback.js';
import { validateMobPool } from './mob-pool.js';

const H = 'a'.repeat(64);
const look = { owner_kind: 'character', owner_slug: 'valentina', look: 'default', variants: [{ variant: 'default', content_hash: H }] };

describe('validateLook (SC-804)', () => {
  test('accepts a valid look', () => expect(validateLook(look).valid).toBe(true));
  test.each([
    ['LOOK_OWNER_INVALID', { ...look, owner_kind: 'location' }],
    ['LOOK_SLUG_INVALID', { ...look, look: 'bad look' }],
    ['LOOK_FIELD_UNKNOWN', { ...look, url: 'http://x' }],
    ['LOOK_HASH_INVALID', { ...look, variants: [{ variant: 'default', content_hash: 'ABC' }] }],
    ['LOOK_VARIANT_DUPLICATE', { ...look, variants: [look.variants[0], look.variants[0]] }],
  ])('%s', (code, raw) => expect(validateLook(raw).issues.map((i) => i.code)).toContain(code));
  test('identity excludes the hash (hash is the version)', () => {
    const rehashed = { ...look, variants: [{ variant: 'default', content_hash: 'd'.repeat(64) }] };
    expect(lookVariantKey(look as never, 'default')).toBe(lookVariantKey(rehashed as never, 'default'));
    expect(lookVariantKey(look as never, 'default')).not.toContain(H);
  });
  test('empty variants rejected; owner errors report their own path', () => {
    expect(validateLook({ ...look, variants: [] }).issues.map((i) => i.path)).toEqual(['variants']);
    expect(validateLook({ ...look, owner_kind: 'x' }).issues.map((i) => i.path)).toEqual(['owner_kind']);
    expect(validateLook({ ...look, owner_slug: 'a b' }).issues.map((i) => i.path)).toEqual(['owner_slug']);
  });
});

describe('fallback chain (SC-807)', () => {
  const l = (name: string, variants: string[]) => ({
    owner_kind: 'character' as const,
    owner_slug: 'v',
    look: name,
    variants: variants.map((variant) => ({ variant, content_hash: H })),
  });
  test('chain degrades expression first, then look', () => {
    expect(fallbackChain({ look: 'winter', variant: 'angry' }).map((c) => `${c.look}/${c.variant}:${c.step}`)).toEqual([
      'winter/angry:exact',
      'winter/default:expression_degraded',
      'default/angry:look_degraded',
      'default/default:look_degraded',
    ]);
  });
  test('missing expression degrades within the look before changing look', () => {
    const r = resolveLookVariant([l('winter', ['default']), l('default', ['default', 'angry'])], { look: 'winter', variant: 'angry' });
    expect(r).toEqual({ resolved: { look: 'winter', variant: 'default' }, step: 'expression_degraded' });
  });
  test('exact hit and total miss', () => {
    expect(resolveLookVariant([l('default', ['default'])], { look: 'default', variant: 'default' }).step).toBe('exact');
    expect(resolveLookVariant([], { look: 'default', variant: 'default' })).toEqual({ resolved: null, step: 'missing' });
  });
});

describe('validateMobPool (SC-805)', () => {
  test('valid pool', () => expect(validateMobPool({ slug: 'dockers', looks: ['a', 'b'] }).valid).toBe(true));
  test.each([
    ['MOB_POOL_LOOKS_INVALID', { slug: 'p', looks: [] }],
    ['MOB_POOL_LOOK_DUPLICATE', { slug: 'p', looks: ['a', 'a'] }],
    ['MOB_POOL_SLUG_INVALID', { slug: 'P P', looks: ['a'] }],
    ['MOB_POOL_FIELD_UNKNOWN', { slug: 'p', looks: ['a'], assets: [] }],
    ['MOB_POOL_NOT_OBJECT', null],
  ])('%s', (code, raw) => expect(validateMobPool(raw).issues.map((i) => i.code)).toContain(code));
});
