import { randomUUID } from 'crypto';
import { queryOLAP, withOLTPTransaction } from '@las-flores/infra';
import { characterKey } from '../database/repositories/RelationshipRepository.js';
import { lockRun } from '../database/repositories/RunClock.js';
import type { SMSMessage } from '../../../shared/src/types/sms.js';

export interface StartThreadTransactionResult {
  status: number;
  payload: { success: false; error: string; timestamp: string; status: number } | null;
  firstMessageId?: string;
  startNodeId?: string;
}

export async function performStartThreadTransaction(
  userId: string,
  characterId: string,
  tree: { start_node_id: string; nodes: Record<string, any> }
): Promise<StartThreadTransactionResult> {
  const errorPayload = (error: string): { success: false; error: string; timestamp: string; status: number } => ({
    success: false,
    error,
    timestamp: new Date().toISOString(),
    status: 0,
  });

  const startNode = tree.nodes[tree.start_node_id];
  if (!startNode) {
    return { status: 500, payload: errorPayload('dialogue_missing_start_node') };
  }

  const firstMessage: SMSMessage = {
    id: randomUUID(),
    author: 'npc',
    text: startNode.text ?? '',
    createdAt: new Date().toISOString(),
    nodeId: tree.start_node_id,
  };

  await withOLTPTransaction(async (client) => {
    const { gameId } = await lockRun(client, userId);
    await client.query(
      `INSERT INTO runtime.message_threads (game_id, character_id, current_node_id, chat_history)
       SELECT $1, ${characterKey('c')}, $3, $4::jsonb FROM characters c WHERE c.id = $2`,
      [gameId, characterId, tree.start_node_id, JSON.stringify([firstMessage])]
    );
  });

  return {
    status: 200,
    payload: null,
    firstMessageId: firstMessage.id,
    startNodeId: tree.start_node_id,
  };
}

export async function emitStartThreadAnalytics(
  userId: string,
  characterId: string,
  firstMessageId: string,
  startNodeId: string
): Promise<void> {
  await queryOLAP(
    `INSERT INTO player_events (user_id, event_type, event_data)
     VALUES ($1, 'sms_received', $2::jsonb)`,
    [userId, JSON.stringify({ characterId, messageId: firstMessageId, nodeId: startNodeId })]
  ).catch((e) => console.error('OLAP sms_received write failed:', e));
}
