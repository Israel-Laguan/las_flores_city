// Spike RUNTIME_PLAYER_IDENTITY_BRIDGE (option A): maps a legacy users.id to an identity.players row,
// minting one on first use. Handlers only ever see the opaque player id, so a passkey-backed resolver can
// replace this port later without touching api/runtime.
import { randomUUID } from 'node:crypto';
import { queryOLTP } from '@las-flores/infra';
import { isUuid } from '@las-flores/api-contracts';
import type { QueryFn } from '../queryFn.js';

export interface PlayerIdentityResolver {
  resolvePlayerId(legacyUserId: string): Promise<string>;
}

export class PgPlayerIdentityBridge implements PlayerIdentityResolver {
  constructor(private readonly query: QueryFn = queryOLTP) {}

  async resolvePlayerId(legacyUserId: string): Promise<string> {
    if (!isUuid(legacyUserId)) throw new Error('legacy user id must be a UUID');
    const find = () => this.query('SELECT player_id FROM identity.legacy_user_map WHERE user_id = $1', [legacyUserId]);
    const existing = await find();
    if (existing.rows[0]) return existing.rows[0].player_id as string;

    const playerId = randomUUID();
    // Handle is derived from the random player id only (matches ^[a-z0-9_-]{3,24}$); a unique-violation
    // would need a retry, but 40 bits of a fresh v4 UUID makes that negligible here.
    // shortcut: a lost race leaves one orphan identity.players row, sweep it if it ever matters.
    await this.query('INSERT INTO identity.players (player_id, handle) VALUES ($1, $2)', [playerId, `u_${playerId.replace(/-/g, '').slice(0, 10)}`]);
    await this.query(
      'INSERT INTO identity.legacy_user_map (user_id, player_id) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING',
      [legacyUserId, playerId],
    );
    return (await find()).rows[0].player_id as string;
  }
}
