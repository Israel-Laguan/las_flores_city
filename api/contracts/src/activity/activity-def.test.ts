import { ACTIVITY_VERBS, validateActivityCatalog, validateActivityDef } from './activity-def.js';

const ok = { slug: 'chat', verb: 'talk', completion: { type: 'none' } };

describe('validateActivityDef (SC-801)', () => {
  test('accepts every verb with completion none', () => {
    for (const verb of ACTIVITY_VERBS) expect(validateActivityDef({ ...ok, verb }).valid).toBe(true);
  });
  test.each([
    ['ACTIVITY_NOT_OBJECT', 'nope'],
    ['ACTIVITY_SLUG_INVALID', { ...ok, slug: 'Bad Slug' }],
    ['ACTIVITY_VERB_INVALID', { ...ok, verb: 'idle' }],
    ['ACTIVITY_COMPLETION_INVALID', { ...ok, completion: { type: 'timer' } }],
    ['ACTIVITY_COMPLETION_INVALID', { ...ok, completion: { type: 'none', ms: 5 } }],
    ['ACTIVITY_FIELD_UNKNOWN', { ...ok, duration: 3 }],
  ])('%s', (code, raw) => {
    expect(validateActivityDef(raw).issues.map((i) => i.code)).toContain(code);
  });
  test('non-array catalog has its own code', () => {
    expect(validateActivityCatalog({}).issues.map((i) => i.code)).toEqual(['ACTIVITY_CATALOG_NOT_ARRAY']);
  });
  test('catalog rejects duplicate slugs', () => {
    const r = validateActivityCatalog([ok, { ...ok, verb: 'work' }]);
    expect(r.issues).toEqual([expect.objectContaining({ code: 'ACTIVITY_DUPLICATE_SLUG', path: '[1].slug' })]);
  });
});
