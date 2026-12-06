import { describe, expect, test } from '@jest/globals';
import { PgPlayerIdentityBridge } from './PgPlayerIdentityBridge.js';

const USER = '11111111-1111-4111-8111-111111111111';

function fake(opts: { mapped?: string; handleConflicts?: number } = {}) {
  const calls: Array<[string, unknown[] | undefined]> = [];
  let txRuns = 0;
  let conflicts = opts.handleConflicts ?? 0;
  const q = async (text: string, params?: unknown[]) => {
    calls.push([text, params]);
    if (text.startsWith('SELECT pg_advisory')) return { rows: [], rowCount: 1 };
    if (text.startsWith('SELECT player_id')) return { rows: opts.mapped ? [{ player_id: opts.mapped }] : [], rowCount: opts.mapped ? 1 : 0 };
    if (text.includes('INTO identity.players')) {
      if (conflicts > 0) { conflicts--; return { rows: [], rowCount: 0 }; }
      return { rows: [{ player_id: params![0] }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const bridge = new PgPlayerIdentityBridge((fn) => { txRuns++; return fn(q as never); });
  return { bridge, calls, txRuns: () => txRuns };
}

describe('PgPlayerIdentityBridge', () => {
  test('returns the mapped player without minting', async () => {
    const { bridge, calls } = fake({ mapped: 'p1' });
    expect(await bridge.resolvePlayerId(USER)).toBe('p1');
    expect(calls.some(([t]) => t.includes('INTO identity.players'))).toBe(false);
  });

  test('mints under an advisory lock in one transaction, with a value-safe handle keyed to USER', async () => {
    const { bridge, calls, txRuns } = fake();
    const id = await bridge.resolvePlayerId(USER);
    expect(txRuns()).toBe(1);
    expect(calls[0][0]).toMatch(/pg_advisory_xact_lock/);
    const insertPlayer = calls.find(([t]) => t.includes('INTO identity.players'))!;
    expect(insertPlayer[1]![1]).toMatch(/^u_[0-9a-f]{16}$/);
    const insertMap = calls.find(([t]) => t.includes('INTO identity.legacy_user_map'))!;
    expect(insertMap[1]).toEqual([USER, id]);
  });

  test('retries with a fresh handle on a unique-handle collision, and gives up after the cap', async () => {
    const retry = fake({ handleConflicts: 2 });
    await retry.bridge.resolvePlayerId(USER);
    expect(retry.calls.filter(([t]) => t.includes('INTO identity.players'))).toHaveLength(3);
    await expect(fake({ handleConflicts: 99 }).bridge.resolvePlayerId(USER)).rejects.toThrow('unique player handle');
  });

  test('memoizes the resolved id: one transaction for repeated calls', async () => {
    const { bridge, txRuns } = fake({ mapped: 'p1' });
    await bridge.resolvePlayerId(USER);
    await bridge.resolvePlayerId(USER);
    expect(txRuns()).toBe(1);
  });

  test('rejects a non-UUID legacy id', async () => {
    await expect(fake().bridge.resolvePlayerId('nope')).rejects.toThrow('UUID');
  });
});
