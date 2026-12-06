import { afterAll, describe, expect, test } from '@jest/globals';
import { queryOLTP } from '@las-flores/infra';
import { PgPlayerIdentityBridge } from '@las-flores/db';

// Dedicated synthetic UUIDs (no real users.id, no other suite's ids). identity.legacy_user_map has no FK to users,
// so no users rows are needed; afterAll deletes exactly the rows these ids created.
const USER_A = 'b1d9e000-0000-4000-8000-000000000a01';
const USER_RACE = 'b1d9e000-0000-4000-8000-000000000a02';

afterAll(async () => {
  const { rows } = await queryOLTP<{ player_id: string }>(
    'SELECT player_id FROM identity.legacy_user_map WHERE user_id = ANY($1::uuid[])',
    [[USER_A, USER_RACE]],
  );
  await queryOLTP('DELETE FROM identity.legacy_user_map WHERE user_id = ANY($1::uuid[])', [[USER_A, USER_RACE]]);
  if (rows.length) await queryOLTP('DELETE FROM identity.players WHERE player_id = ANY($1::uuid[])', [rows.map((r) => r.player_id)]);
});

describe('PgPlayerIdentityBridge on the real schema', () => {
  test('mints once, maps stably, and the handle is value-safe', async () => {
    const first = await new PgPlayerIdentityBridge().resolvePlayerId(USER_A);
    const second = await new PgPlayerIdentityBridge().resolvePlayerId(USER_A); // fresh instance: bypasses the memo
    expect(second).toBe(first);
    const { rows } = await queryOLTP('SELECT handle FROM identity.players WHERE player_id = $1', [first]);
    expect(rows[0].handle).toMatch(/^u_[0-9a-f]{16}$/);
  });

  test('concurrent first resolutions for one user create exactly one player (no orphans)', async () => {
    const ids = await Promise.all(Array.from({ length: 8 }, () => new PgPlayerIdentityBridge().resolvePlayerId(USER_RACE)));
    expect(new Set(ids).size).toBe(1);
    const players = await queryOLTP('SELECT count(*)::int AS c FROM identity.players WHERE player_id = $1', [ids[0]]);
    expect(players.rows[0].c).toBe(1);
    const mapped = await queryOLTP('SELECT count(*)::int AS c FROM identity.legacy_user_map WHERE user_id = $1', [USER_RACE]);
    expect(mapped.rows[0].c).toBe(1);
    // Orphan check: every player minted by this race is the mapped one. (8 callers, 1 player row total.)
    const orphans = await queryOLTP(
      `SELECT count(*)::int AS c FROM identity.players p WHERE p.handle LIKE 'u\\_%' AND NOT EXISTS (
         SELECT 1 FROM identity.legacy_user_map m WHERE m.player_id = p.player_id) AND p.created_at > NOW() - INTERVAL '1 minute'`,
    );
    expect(orphans.rows[0].c).toBe(0);
  });
});
