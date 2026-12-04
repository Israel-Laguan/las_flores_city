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
  it('stops at the depth limit instead of recursing forever', () => {
    const cyc: any = {}; let cur = cyc; for (let i = 0; i < 50; i++) { cur.n = {}; cur = cur.n; }
    cur.leaf = 'TODO';
    expect(findPlaceholderPaths(cyc)).toEqual([]);
  });
});
