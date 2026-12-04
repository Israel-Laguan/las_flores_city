import type { Look } from '@las-flores/api-contracts';
import { checkAssetCoverage, type CoverageSubject } from './coverage.js';

const H = 'b'.repeat(64);
const look = (owner: string, name: string, variants: string[]): Look => ({
  owner_kind: 'character', owner_slug: owner, look: name, variants: variants.map((variant) => ({ variant, content_hash: H })),
});
const codes = (r: ReturnType<typeof checkAssetCoverage>) => r.issues.map((i) => `${i.code}:${i.severity}`);

describe('checkAssetCoverage (SC-808/809)', () => {
  test('a named character missing its base look fails', () => {
    const subjects: CoverageSubject[] = [{ character_slug: 'valentina', tier: 'named', looks: [look('valentina', 'winter', ['default'])] }];
    const r = checkAssetCoverage({ subjects, pool_looks: new Map(), requests: [] });
    expect(r.valid).toBe(false);
    expect(codes(r)).toEqual(['ASSET_BASE_LOOK_MISSING:error']);
  });

  test('missing optional expression warns for named, hints for cameo, and still passes', () => {
    const mk = (tier: 'named' | 'cameo'): CoverageSubject => ({ character_slug: 'c', tier, looks: [look('c', 'default', ['default'])] });
    const req = [{ character_slug: 'c', look: 'default', variant: 'angry' }];
    const named = checkAssetCoverage({ subjects: [mk('named')], pool_looks: new Map(), requests: req });
    const cameo = checkAssetCoverage({ subjects: [mk('cameo')], pool_looks: new Map(), requests: req });
    expect(named.valid && cameo.valid).toBe(true);
    expect(codes(named)).toEqual(['ASSET_VARIANT_DEGRADED:warning']);
    expect(codes(cameo)).toEqual(['ASSET_VARIANT_DEGRADED:hint']);
  });

  test('one mob pool serves several mobs with no per-character look rows', () => {
    const pool = [look('dockers', 'default', ['default'])];
    const subjects: CoverageSubject[] = ['m1', 'm2', 'm3'].map((c) => ({ character_slug: c, tier: 'mob', looks: [], pool_slug: 'dockers' }));
    const r = checkAssetCoverage({ subjects, pool_looks: new Map([['dockers', pool]]), requests: [] });
    expect(r.issues).toEqual([]);
  });

  test('a mob with no / unknown / empty pool fails', () => {
    const subjects: CoverageSubject[] = [
      { character_slug: 'a', tier: 'mob', looks: [] },
      { character_slug: 'b', tier: 'mob', looks: [], pool_slug: 'nope' },
    ];
    expect(codes(checkAssetCoverage({ subjects, pool_looks: new Map(), requests: [] }))).toEqual(['ASSET_POOL_MISSING:error', 'ASSET_POOL_MISSING:error']);
  });

  test('a pool that exists with zero looks fails', () => {
    const subjects: CoverageSubject[] = [{ character_slug: 'c', tier: 'mob', looks: [], pool_slug: 'empty' }];
    expect(codes(checkAssetCoverage({ subjects, pool_looks: new Map([['empty', []]]), requests: [] }))).toEqual(['ASSET_POOL_MISSING:error']);
  });

  test('a mob request the non-empty pool cannot resolve is an error, not silently covered', () => {
    const subjects: CoverageSubject[] = [{ character_slug: 'm', tier: 'mob', looks: [], pool_slug: 'p' }];
    const pool = new Map([['p', [look('p', 'winter', ['angry'])]]]);
    const r = checkAssetCoverage({ subjects, pool_looks: pool, requests: [{ character_slug: 'm', look: 'default', variant: 'default' }] });
    expect(r.valid).toBe(false);
    expect(codes(r)).toEqual(['ASSET_REQUEST_UNRESOLVABLE:error']);
  });

  test('a request for a character with no subject is an error', () => {
    const r = checkAssetCoverage({ subjects: [], pool_looks: new Map(), requests: [{ character_slug: 'ghost', look: 'default', variant: 'default' }] });
    expect(codes(r)).toEqual(['ASSET_REQUEST_SUBJECT_UNKNOWN:error']);
  });
});
