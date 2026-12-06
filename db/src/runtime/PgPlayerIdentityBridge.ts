// Spike RUNTIME_PLAYER_IDENTITY_BRIDGE (option A): maps a legacy users.id to an identity.players row,
// minting one on first use. Handlers only ever see the opaque player id, so a passkey-backed resolver can
// replace this port later without touching api/runtime.
import { randomUUID } from 'node:crypto';
import { withOLTPTransaction } from '@las-flores/infra';
import { isUuid } from '@las-flores/api-contracts';
import type { QueryFn } from '../queryFn.js';

export interface PlayerIdentityResolver {
  resolvePlayerId(legacyUserId: string): Promise<string>;
}

type Tx = <T>(fn: (q: QueryFn) => Promise<T>) => Promise<T>;
const defaultTx: Tx = (fn) => withOLTPTransaction((client) => fn(client.query.bind(client) as QueryFn));

const HANDLE_ATTEMPTS = 5;

export class PgPlayerIdentityBridge implements PlayerIdentityResolver {
  // The mapping is write-once, so a resolved id never changes: cache it and skip the round trip on hot GETs.
  private readonly resolved = new Map<string, string>();

  constructor(private readonly tx: Tx = defaultTx) {}

  async resolvePlayerId(legacyUserId: string): Promise<string> {
    if (!isUuid(legacyUserId)) throw new Error('legacy user id must be a UUID');
    const cached = this.resolved.get(legacyUserId);
    if (cached) return cached;
    const playerId = await this.tx((q) => this.resolveInTx(q, legacyUserId));
    this.resolved.set(legacyUserId, playerId);
    return playerId;
  }

  private async resolveInTx(q: QueryFn, legacyUserId: string): Promise<string> {
    // Serialise first-use per user so concurrent callers can't each mint a player (the losers would be orphans).
    await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`legacy_user_map:${legacyUserId}`]);
    const existing = await q('SELECT player_id FROM identity.legacy_user_map WHERE user_id = $1', [legacyUserId]);
    if (existing.rows[0]) return existing.rows[0].player_id as string;

    // Handle derives from a random id only (matches ^[a-z0-9_-]{3,24}$, never email/username): `u_` + 16 hex.
    // A unique-handle collision inserts no row, so retry with a fresh id.
    for (let attempt = 0; attempt < HANDLE_ATTEMPTS; attempt++) {
      const candidate = randomUUID();
      const handle = `u_${candidate.replace(/-/g, '').slice(0, 16)}`;
      const minted = await q(
        'INSERT INTO identity.players (player_id, handle) VALUES ($1, $2) ON CONFLICT (handle) DO NOTHING RETURNING player_id',
        [candidate, handle],
      );
      if (!minted.rows[0]) continue;
      await q('INSERT INTO identity.legacy_user_map (user_id, player_id) VALUES ($1, $2)', [legacyUserId, candidate]);
      return candidate;
    }
    throw new Error('could not allocate a unique player handle');
  }
}
