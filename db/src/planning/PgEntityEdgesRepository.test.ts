import { describe, expect, it, jest } from '@jest/globals';
import type { QueryFn } from '../queryFn.js';
import { PgEntityEdgesRepository } from './PgEntityEdgesRepository.js';

describe('PgEntityEdgesRepository', () => {
  it('replaces edges for a source via DELETE + unnest INSERT', async () => {
    const query = jest.fn<QueryFn>().mockResolvedValueOnce({ rows: [] } as never).mockResolvedValueOnce({
      rows: [{ inserted: 1 }],
    } as never);
    const repo = new PgEntityEdgesRepository(query);

    const count = await repo.replaceEdgesForSource('scene_def', 'alley', [
      {
        from_type: 'scene_def',
        from_slug: 'alley',
        edge_kind: 'at_location',
        to_type: 'location',
        to_slug: 'docks',
        attrs: { note: 'v1' },
      },
    ]);

    expect(count).toBe(1);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][0]).toContain('DELETE FROM planning.entity_edges');
    expect(query.mock.calls[1][0]).toContain('INSERT INTO planning.entity_edges');
  });

  it('skips INSERT when edge list is empty', async () => {
    const query = jest.fn<QueryFn>().mockResolvedValueOnce({ rows: [] } as never);
    const repo = new PgEntityEdgesRepository(query);

    expect(await repo.replaceEdgesForSource('scene_def', 'alley', [])).toBe(0);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('executes recursive CTE reachability and pg_trgm alias hint queries', async () => {
    const query = jest
      .fn<QueryFn>()
      .mockResolvedValueOnce({ rows: [{ node_type: 'dialogue', node_slug: 'dlg_1', min_depth: 1 }] } as never)
      .mockResolvedValueOnce({
        rows: [{ entity_type: 'character', slug: 'marcus', name: 'Marcus', similarity: 0.6 }],
      } as never);
    const repo = new PgEntityEdgesRepository(query);

    const reachable = await repo.findReachableFrom('scene_def', 'alley', 16);
    expect(reachable).toEqual([{ node_type: 'dialogue', node_slug: 'dlg_1', min_depth: 1 }]);
    expect(query.mock.calls[0][0]).toContain('WITH RECURSIVE walk AS');
    expect(query.mock.calls[0][1]).toEqual(['scene_def', 'alley', 16]);

    const hints = await repo.suggestAliasHints('character', 'marcs', 3, 0.25);
    expect(hints).toEqual([{ entity_type: 'character', slug: 'marcus', name: 'Marcus', similarity: 0.6 }]);
    expect(query.mock.calls[1][0]).toContain('similarity');
    expect(query.mock.calls[1][1]).toEqual(['marcs', 0.25, 3]);
  });

  it('returns empty hints on blank query without hitting DB', async () => {
    const query = jest.fn<QueryFn>();
    const repo = new PgEntityEdgesRepository(query);
    expect(await repo.suggestAliasHints('flag', '   ')).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
});
