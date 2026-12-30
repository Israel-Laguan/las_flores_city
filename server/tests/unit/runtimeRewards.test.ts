import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const deleteCache = jest.fn(async (_key: string) => undefined);
const invalidatePattern = jest.fn(async (_pattern: string) => 0);
const queryOLAP = jest.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] }));
jest.mock('@las-flores/infra', () => ({ deleteCache, invalidatePattern, queryOLAP, queryOLTP: jest.fn(), oltpPool: {}, withOLTPTransaction: jest.fn() }));

import { afterRuntimeRewards, runtimeRewards } from '../../src/services/runtimeRewards.js';

/** Fake client: one run, in which claims are unique per key. */
function fakeClient(items: string[] = []) {
  const claims = new Set<string>();
  const owned = new Set<string>();
  const updates: unknown[][] = [];
  const query = async (sql: string, params: unknown[]) => {
    if (sql.includes('mission_reward_claims')) {
      const key = params[1] as string;
      if (key.length > 255) throw new Error('value too long for type character varying(255)');
      if (claims.has(key)) return { rows: [] };
      claims.add(key);
      return { rows: [{ id: 'claim' }] };
    }
    if (sql.includes('INTO player_vault')) {
      if (owned.has(params[1] as string)) return { rows: [] };
      owned.add(params[1] as string);
      return { rows: [{ item_id: params[1] }] };
    }
    if (sql.includes('FROM vault_items')) return { rows: items.includes(params[0] as string) ? [{ id: params[0], title: 'Item' }] : [] };
    if (!sql.trim().startsWith('UPDATE')) return { rows: [{ credits: 0, gold_credits: 0 }] };
    updates.push([sql.replace(/\s+/g, ' ').trim(), params]);
    return { rows: [{}] };
  };
  return { client: { query } as never, updates };
}

describe('runtimeRewards', () => {
  beforeEach(() => { deleteCache.mockClear(); invalidatePattern.mockClear(); queryOLAP.mockClear(); });

  it('pays a grant once per claim, into the right currency', async () => {
    const { client, updates } = fakeClient();
    const rewards = runtimeRewards(client, 'u1');
    expect(await rewards.grantCredits('p', 'd:node:a', { amount: 5, currency: 'credits' })).toBe(true);
    expect(await rewards.grantCredits('p', 'd:node:a', { amount: 5, currency: 'credits' })).toBe(false);
    expect(await rewards.grantCredits('p', 'd:node:b', { amount: 7, currency: 'gold_credits' })).toBe(true);
    expect(updates).toHaveLength(2);
    expect(updates[0]).toEqual([expect.stringMatching(/UPDATE runtime\.games SET credits = credits \+ \$2/), ['u1', 5]]);
    expect(updates[1]).toEqual([expect.stringMatching(/UPDATE player_states SET gold_credits = gold_credits \+ \$2/), ['u1', 7]]);
  });

  it('keeps claims distinct and within the column limit for ids of any length', async () => {
    const rewards = runtimeRewards(fakeClient().client, 'u1');
    const long = 'x'.repeat(400);
    expect(await rewards.grantCredits('p', `${long}a`, { amount: 5, currency: 'credits' })).toBe(true);
    expect(await rewards.grantCredits('p', `${long}b`, { amount: 5, currency: 'credits' })).toBe(true);
    expect(await rewards.grantCredits('p', `${long}a`, { amount: 5, currency: 'credits' })).toBe(false);
  });

  it('says whether an unlocked item is new', async () => {
    const rewards = runtimeRewards(fakeClient(['v']).client, 'u1');
    expect(await rewards.unlockVaultItem('p', 'v')).toEqual({ id: 'v', title: 'Item', isNew: true });
    expect(await rewards.unlockVaultItem('p', 'v')).toMatchObject({ isNew: false });
  });

  it('does not insert an unknown vault item', async () => {
    const { client, updates } = fakeClient();
    expect(await runtimeRewards(client, 'u1').unlockVaultItem('p', 'nope')).toBeUndefined();
    expect(updates).toEqual([]);
  });

  it('drops stale caches after a reward, does nothing without one, and never throws', async () => {
    await afterRuntimeRewards('u1', 'd', {});
    expect(deleteCache).not.toHaveBeenCalled();
    await afterRuntimeRewards('u1', 'd', { unlockedVaultItems: [{ id: 'v', title: 'V' }], grantedCredits: [{ amount: 5, currency: 'credits' }, { amount: 7, currency: 'gold_credits' }] });
    expect(invalidatePattern).toHaveBeenCalledWith('user:vault:u1:nsfw:*'); // routes/vault.ts caches per entitlement
    expect(queryOLAP).toHaveBeenCalledTimes(3);
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    queryOLAP.mockRejectedValueOnce(new Error('olap down'));
    await expect(afterRuntimeRewards('u1', 'd', { alignmentChange: 'loyalist' })).resolves.toBeUndefined();
    expect(log).toHaveBeenCalled();
  });
});
