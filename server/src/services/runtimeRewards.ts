// SC-901: rewards earned in runtime dialogues. Vault items and gold credits belong to the account, credits to the run.
// The faction still sits in the legacy player table, until that moves.
import { createHash } from 'node:crypto';
import type { ApplyDialogueChoiceResult, PlayerRewards } from '@las-flores/api-runtime';
import { deleteCache, invalidatePattern, queryOLAP } from '@las-flores/infra';
import type pg from 'pg';
import { tryClaimReward } from '../database/repositories/PlayerStateRepository.write.currency.js';
import { PlayerStateRepository } from '../database/repositories/PlayerStateRepository.js';
import { userStateCacheKey } from '../routes/player-helpers.js';

/** Bound to the choice's transaction, so a rejected choice pays nothing. `userId` is the legacy users.id. */
export function runtimeRewards(client: pg.PoolClient, userId: string): PlayerRewards {
  return {
    async unlockVaultItem(_playerId, itemId) {
      const { rows } = await client.query<{ id: string; title: string }>('SELECT id, title FROM vault_items WHERE id = $1', [itemId]);
      if (!rows[0]) return undefined;
      const inserted = await client.query('INSERT INTO player_vault (user_id, item_id) VALUES ($1, $2) ON CONFLICT (user_id, item_id) DO NOTHING RETURNING item_id', [userId, itemId]);
      return { ...rows[0], isNew: inserted.rows.length > 0 };
    },
    async grantCredits(_playerId, claimKey, { amount, currency }) {
      // Ids in a claim have no length limit but claim_key and node_id are VARCHAR(255): key by hash, keep node_id readable.
      // dialogue_id is a UUID column but runtime dialogues are named by slug: store a UUID derived from the claim.
      const claimed = await tryClaimReward(client, userId, {
        key: `runtime_${userId}_${createHash('sha256').update(claimKey).digest('hex')}`,
        dialogueId: createHash('md5').update(claimKey).digest('hex'),
        nodeId: claimKey.slice(0, 255),
        oncePerAccount: currency === 'gold_credits',
      });
      if (!claimed) return false;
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
  for (const item of r.unlockedVaultItems ?? []) events.push(['vault_item_unlocked', { itemId: item.id }]);
  for (const grant of r.grantedCredits ?? []) events.push(['credits_granted', grant]);
  if (r.alignmentChange) events.push(['alignment_locked', { alignment: r.alignmentChange, dialogue: dialogueSlug, choice_id: r.choice?.id }]);
  if (events.length === 0) return;
  try {
    await Promise.all([
      deleteCache(userStateCacheKey(userId)),
      ...(r.unlockedVaultItems ? [invalidatePattern(`user:vault:${userId}:nsfw:*`)] : []),
      ...events.map(([type, data]) =>
        queryOLAP('INSERT INTO player_events (id, user_id, event_type, event_data) VALUES (gen_random_uuid(), $1, $2, $3)', [userId, type, JSON.stringify(data)])),
    ]);
  } catch (err) {
    console.error('[runtime] reward side effects failed', err);
  }
}
