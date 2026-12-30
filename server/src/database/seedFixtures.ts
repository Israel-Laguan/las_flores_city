import { withOLTPTransaction } from '@las-flores/infra';
import { characterKey } from './repositories/RelationshipRepository.js';
import { lockRun } from './repositories/RunClock.js';

export const VAULT_ITEM_IDS = [
  '11111111-2222-4333-8444-555555550001',
  '44444444-5555-4666-8777-888888880001',
  '88888888-9999-4aaa-8bbb-cccccccc0001',
];

export const ARIA_CHARACTER_ID = '550e8400-e29b-41d4-a716-446655440001';

export const TS_BASE = '2077-01-15T08:00:00.000Z';
export const TS_PLUS_1S = '2077-01-15T08:00:01.000Z';

export const SMS_CHAT_HISTORY = [
  {
    id: '00000000-0000-0000-0000-000000000001',
    author: 'npc',
    text: 'Welcome to Las Flores, new arrival. Your orientation packet is ready.',
    createdAt: TS_BASE,
    nodeId: 'msg_1',
  },
  {
    id: '00000000-0000-0000-0000-000000000002',
    author: 'npc',
    text: 'Please report to the Welcome Center at your earliest convenience.',
    createdAt: TS_PLUS_1S,
    nodeId: 'msg_1',
  },
];

/** Puts ARIA's welcome thread in the player's active run, as new. The player needs a player_states row. */
export async function seedMessageThread(userId: string): Promise<void> {
  await withOLTPTransaction(async (client) => {
    const { gameId } = await lockRun(client, userId);
    const { rowCount } = await client.query(
      `INSERT INTO runtime.message_threads (game_id, character_id, current_node_id, chat_history)
       SELECT $1, ${characterKey('c')}, 'msg_1', $3::jsonb FROM characters c WHERE c.id = $2
       ON CONFLICT (game_id, character_id) DO UPDATE SET
         current_node_id = EXCLUDED.current_node_id, chat_history = EXCLUDED.chat_history, unread = TRUE, last_npc_message_at = NOW()`,
      [gameId, ARIA_CHARACTER_ID, JSON.stringify(SMS_CHAT_HISTORY)]
    );
    if (!rowCount) throw new Error(`No thread seeded: character ${ARIA_CHARACTER_ID} (ARIA) does not exist, run the content migration first`);
  });
}
