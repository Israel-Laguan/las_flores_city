// SC-901: account rewards earned in runtime dialogues (vault items, credits, faction). They stay in the legacy
// player tables, which the phone apps read, until those tables move.
import type { ApplyDialogueChoiceResult, PlayerRewards } from '@las-flores/api-runtime';
import { deleteCache, queryOLAP } from '@las-flores/infra';
import type pg from 'pg';
import { PlayerStateRepository } from '../database/repositories/PlayerStateRepository.js';
import { userStateCacheKey } from '../routes/player-helpers.js';

/** Bound to the choice's transaction, so a rejected choice pays nothing. `userId` is the legacy users.id. */
export function runtimeRewards(client: pg.PoolClient, userId: string): PlayerRewards {
  return {
    async unlockVaultItem(_playerId, itemId) {
      const { rows } = await client.query<{ id: string; title: string }>('SELECT id, title FROM vault_items WHERE id = $1', [itemId]);
      if (!rows[0]) return undefined;
      await client.query('INSERT INTO player_vault (user_id, item_id) VALUES ($1, $2) ON CONFLICT (user_id, item_id) DO NOTHING', [userId, itemId]);
      return rows[0];
    },
    async grantCredits(_playerId, claimKey, { amount, currency }) {
      // dialogue_id is a UUID column but runtime dialogues are named by slug: store a UUID derived from the claim.
      const { rows } = await client.query(
        `INSERT INTO mission_reward_claims (user_id, claim_key, dialogue_id, node_id)
         VALUES ($1, $2, md5($3)::uuid, $3) ON CONFLICT (claim_key) DO NOTHING RETURNING id`,
        [userId, `runtime_${userId}_${claimKey}`, claimKey],
      );
      if (!rows[0]) return false;
      if (currency === 'credits') await PlayerStateRepository.modifyBalance(client, userId, amount);
      else await PlayerStateRepository.modifyBalance(client, userId, undefined, amount);
      return true;
    },
    async setAlignment(_playerId, alignment) {
      await PlayerStateRepository.setAlignment(client, userId, alignment);
    },
  };
}

/** Cache drops and telemetry after the choice committed; a failure here must not fail the choice. */
export async function afterRuntimeRewards(userId: string, dialogueSlug: string, r: Partial<ApplyDialogueChoiceResult>): Promise<void> {
  const events: Array<[string, object]> = [];
  if (r.unlockedVaultItem) events.push(['vault_item_unlocked', { itemId: r.unlockedVaultItem.id }]);
  if (r.grantedCredits) events.push(['credits_granted', r.grantedCredits]);
  if (r.alignmentChange) events.push(['alignment_locked', { alignment: r.alignmentChange, dialogue: dialogueSlug, choice_id: r.choice?.id }]);
  if (events.length === 0) return;
  try {
    await Promise.all([
      deleteCache(userStateCacheKey(userId)),
      ...(r.unlockedVaultItem ? [deleteCache(`user:vault:${userId}`)] : []),
      ...events.map(([type, data]) =>
        queryOLAP('INSERT INTO player_events (id, user_id, event_type, event_data) VALUES (gen_random_uuid(), $1, $2, $3)', [userId, type, JSON.stringify(data)])),
    ]);
  } catch (err) {
    console.error('[runtime] reward side effects failed', err);
  }
}
