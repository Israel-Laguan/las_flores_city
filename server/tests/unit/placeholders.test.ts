import { describe, expect, it } from '@jest/globals';
import { findPlaceholderPaths } from '../../src/content/placeholders.js';

describe('findPlaceholderPaths', () => {
  it('finds TODO placeholders at nested, array and root paths', () => {
    expect(findPlaceholderPaths({ description: 'TODO: Add description', metadata: { personality: ' TODO' }, nodes: [{ text: 'ok' }, { text: 'TODO: x' }] }))
      .toEqual(['description', 'metadata.personality', 'nodes[1].text']);
    expect(findPlaceholderPaths('TODO: Add')).toEqual(['(root)']);
  });
  it('ignores real prose that merely contains the word, non-strings and null', () => {
    expect(findPlaceholderPaths({ a: 'Todos los dias', b: 'A TODO list on the wall', c: 5, d: null, e: [] })).toEqual([]);
  });
  it('finds a TODO nested far deeper than any fixed cap would allow', () => {
    const root: any = {}; let cur = root;
    for (let i = 0; i < 200; i++) { cur.n = {}; cur = cur.n; }
    cur.leaf = 'TODO: deep';
    expect(findPlaceholderPaths(root)).toHaveLength(1);
  });
  it('terminates on a cyclic graph (YAML aliases) and still reports the TODO once', () => {
    const a: any = { text: 'TODO: x' }; a.self = a;
    expect(findPlaceholderPaths({ a, b: a })).toEqual(['a.text']);
  });
});
