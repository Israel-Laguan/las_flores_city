import { describe, expect, test } from '@jest/globals';
import { PgPlayerIdentityBridge } from './PgPlayerIdentityBridge.js';

const USER = '11111111-1111-4111-8111-111111111111';

describe('PgPlayerIdentityBridge', () => {
  test('returns the mapped player without minting', async () => {
    const calls: string[] = [];
    const id = await new PgPlayerIdentityBridge(async (text) => {
      calls.push(text);
      return { rows: [{ player_id: 'p1' }], rowCount: 1 };
    }).resolvePlayerId(USER);
    expect(id).toBe('p1');
    expect(calls).toHaveLength(1);
  });

  test('mints a value-safe handle on first use and maps it', async () => {
    const inserts: Array<[string, unknown[] | undefined]> = [];
    let mapped: string | undefined;
    const bridge = new PgPlayerIdentityBridge(async (text, params) => {
      if (text.startsWith('SELECT')) return { rows: mapped ? [{ player_id: mapped }] : [], rowCount: mapped ? 1 : 0 };
      inserts.push([text, params]);
      if (text.includes('legacy_user_map')) mapped = params![1] as string;
      return { rows: [], rowCount: 1 };
    });
    const id = await bridge.resolvePlayerId(USER);
    expect(id).toBe(mapped);
    expect(inserts[0][1]![1]).toMatch(/^u_[0-9a-f]{10}$/);
    expect(inserts[0][1]![1]).toMatch(/^[a-z0-9_-]{3,24}$/);
  });

  test('rejects a non-UUID legacy id', async () => {
    await expect(new PgPlayerIdentityBridge(async () => ({ rows: [], rowCount: 0 })).resolvePlayerId('nope')).rejects.toThrow('UUID');
  });
});
