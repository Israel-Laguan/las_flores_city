import { isValidEntityEdgeRow } from '@las-flores/api-contracts';
import { projectMobPoolEdges } from './pool-edge-projection.js';

describe('projectMobPoolEdges (SC-805)', () => {
  test('emits has_look and character_uses_pool edges, deduped and valid', () => {
    const edges = projectMobPoolEdges(
      [{ slug: 'dockers', looks: ['a', 'b'] }],
      [
        { character_slug: 'm1', pool_slug: 'dockers' },
        { character_slug: 'm2', pool_slug: 'dockers' },
        { character_slug: 'm1', pool_slug: 'dockers' },
      ],
    );
    expect(edges.map((e) => `${e.from_slug}-${e.edge_kind}->${e.to_slug}`)).toEqual([
      'dockers-has_look->dockers/a',
      'dockers-has_look->dockers/b',
      'm1-character_uses_pool->dockers',
      'm2-character_uses_pool->dockers',
    ]);
    expect(edges.every(isValidEntityEdgeRow)).toBe(true);
  });
});

describe('conflicting pool assignments', () => {
  test('one character in two pools throws; re-stating the same pool does not', () => {
    const pools = [{ slug: 'a', looks: ['x'] }, { slug: 'b', looks: ['x'] }];
    expect(() => projectMobPoolEdges(pools, [{ character_slug: 'm', pool_slug: 'a' }, { character_slug: 'm', pool_slug: 'b' }])).toThrow(/multiple mob pools/);
    expect(() => projectMobPoolEdges(pools, [{ character_slug: 'm', pool_slug: 'a' }, { character_slug: 'm', pool_slug: 'a' }])).not.toThrow();
  });
});
