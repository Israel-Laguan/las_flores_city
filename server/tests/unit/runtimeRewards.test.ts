import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const deleteCache = jest.fn(async (_key: string) => undefined);
const queryOLAP = jest.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] }));
jest.mock('@las-flores/infra', () => ({ deleteCache, queryOLAP, queryOLTP: jest.fn(), oltpPool: {}, withOLTPTransaction: jest.fn() }));

import { afterRuntimeRewards, runtimeRewards } from '../../src/services/runtimeRewards.js';

/** Fake client: claims are unique per key, like mission_reward_claims.claim_key. */
function fakeClient(items: string[] = []) {
  const claims = new Set<string>();
  const updates: unknown[][] = [];
  const query = async (sql: string, params: unknown[]) => {
    if (sql.includes('mission_reward_claims')) {
      const key = params[1] as string;
      if (claims.has(key)) return { rows: [] };
      claims.add(key);
      return { rows: [{ id: 'claim' }] };
    }
    if (sql.includes('FROM vault_items')) return { rows: items.includes(params[0] as string) ? [{ id: params[0], title: 'Item' }] : [] };
    updates.push([sql.replace(/\s+/g, ' ').trim(), params]);
    return { rows: [{}] };
  };
  return { client: { query } as never, updates };
}

describe('runtimeRewards', () => {
  beforeEach(() => { deleteCache.mockClear(); queryOLAP.mockClear(); });

  it('pays a grant once per claim, into the right currency', async () => {
    const { client, updates } = fakeClient();
    const rewards = runtimeRewards(client, 'u1');
    expect(await rewards.grantCredits('p', 'd:node:a', { amount: 5, currency: 'credits' })).toBe(true);
    expect(await rewards.grantCredits('p', 'd:node:a', { amount: 5, currency: 'credits' })).toBe(false);
    expect(await rewards.grantCredits('p', 'd:node:b', { amount: 7, currency: 'gold_credits' })).toBe(true);
    expect(updates).toHaveLength(2);
    expect(updates[0]).toEqual([expect.stringMatching(/SET credits = credits \+ \$1/), [5, 'u1']]);
    expect(updates[1]).toEqual([expect.stringMatching(/SET gold_credits = gold_credits \+ \$1/), [7, 'u1']]);
  });

  it('does not insert an unknown vault item', async () => {
    const { client, updates } = fakeClient();
    expect(await runtimeRewards(client, 'u1').unlockVaultItem('p', 'nope')).toBeUndefined();
    expect(updates).toEqual([]);
  });

  it('drops stale caches after a reward, does nothing without one, and never throws', async () => {
    await afterRuntimeRewards('u1', 'd', {});
    expect(deleteCache).not.toHaveBeenCalled();
    await afterRuntimeRewards('u1', 'd', { unlockedVaultItem: { id: 'v', title: 'V' } });
    expect(deleteCache.mock.calls.map(([k]) => k)).toContain('user:vault:u1');
    expect(queryOLAP).toHaveBeenCalledTimes(1);
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    queryOLAP.mockRejectedValueOnce(new Error('olap down'));
    await expect(afterRuntimeRewards('u1', 'd', { alignmentChange: 'loyalist' })).resolves.toBeUndefined();
    expect(log).toHaveBeenCalled();
  });
});
