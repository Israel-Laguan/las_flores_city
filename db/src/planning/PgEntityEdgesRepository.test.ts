import { describe, expect, it, jest } from '@jest/globals';
import type { QueryFn } from '../queryFn.js';
import { PgEntityEdgesRepository, type TxRunner } from './PgEntityEdgesRepository.js';

describe('PgEntityEdgesRepository', () => {
  it('replaces edges atomically via runInTx (DELETE + unnest INSERT)', async () => {
    const q = jest.fn<QueryFn>().mockResolvedValueOnce({ rows: [] } as never).mockResolvedValueOnce({
      rows: [{ inserted: 1 }],
    } as never);
    const runInTx: TxRunner = async (fn) => fn(q);
    const repo = new PgEntityEdgesRepository(q, runInTx);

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
    expect(q).toHaveBeenCalledTimes(2);
    expect(q.mock.calls[0][0]).toContain('DELETE FROM planning.entity_edges');
    expect(q.mock.calls[1][0]).toContain('INSERT INTO planning.entity_edges');
  });

  it('propagates INSERT failure to transaction runner for rollback', async () => {
    const q = jest
      .fn<QueryFn>()
      .mockResolvedValueOnce({ rows: [] } as never)
      .mockRejectedValueOnce(new Error('insert failed'));
    const rolledBack = jest.fn();
    const runInTx: TxRunner = async (fn) => {
      try {
        return await fn(q);
      } catch (err) {
        rolledBack();
        throw err;
      }
    };
    const repo = new PgEntityEdgesRepository(q, runInTx);

    await expect(
      repo.replaceEdgesForSource('scene_def', 'alley', [
        {
          from_type: 'scene_def',
          from_slug: 'alley',
          edge_kind: 'at_location',
          to_type: 'location',
          to_slug: 'docks',
          attrs: {},
        },
      ]),
    ).rejects.toThrow('insert failed');
    expect(rolledBack).toHaveBeenCalledTimes(1);
  });

  it('skips INSERT when edge list is empty', async () => {
    const query = jest.fn<QueryFn>().mockResolvedValueOnce({ rows: [] } as never);
    const repo = new PgEntityEdgesRepository(query);

    expect(await repo.replaceEdgesForSource('scene_def', 'alley', [])).toBe(0);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('returns [] for maxDepth <= 0 without querying DB', async () => {
    const query = jest.fn<QueryFn>();
    const repo = new PgEntityEdgesRepository(query);
    expect(await repo.findReachableFrom('scene_def', 'alley', 0)).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('executes deduplicated recursive CTE reachability and indexed pg_trgm alias hint queries', async () => {
    const query = jest
      .fn<QueryFn>()
      .mockResolvedValueOnce({ rows: [{ node_type: 'dialogue', node_slug: 'dlg_1', min_depth: 1 }] } as never)
      .mockResolvedValueOnce({
        rows: [{ entity_type: 'character', slug: 'marcus', name: 'Marcus', similarity: 0.6 }],
      } as never);
    const repo = new PgEntityEdgesRepository(query);

    const reachable = await repo.findReachableFrom('scene_def', 'alley', 16);
    expect(reachable).toEqual([{ node_type: 'dialogue', node_slug: 'dlg_1', min_depth: 1 }]);
    expect(query.mock.calls[0][0]).toContain('dedup_edges AS');
    expect(query.mock.calls[0][1]).toEqual(['scene_def', 'alley', 16]);

    const hints = await repo.suggestAliasHints('character', 'marcs', 3, 0.25);
    expect(hints).toEqual([{ entity_type: 'character', slug: 'marcus', name: 'Marcus', similarity: 0.6 }]);
    expect(query.mock.calls[1][0]).toContain('set_limit($2::real)');
    expect(query.mock.calls[1][0]).toContain('slug % $1');
    expect(query.mock.calls[1][1]).toEqual(['marcs', 0.25, 3]);
  });

  it('returns empty hints on blank query without hitting DB', async () => {
    const query = jest.fn<QueryFn>();
    const repo = new PgEntityEdgesRepository(query);
    expect(await repo.suggestAliasHints('flag', '   ')).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
});
