/* eslint-disable max-lines */
import { queryOLAP, withOLTPTransaction } from '@las-flores/infra';
import {
  filterChoices,
  processChoiceInTransaction,
  type ProcessChoiceResult,
} from './dialogue-helpers.js';
import { buildChooseResponse, buildChoiceTelemetryEventData, type ChunkPayload } from './dialogue-response-helpers.js';
import { resolveChunkSpeakers } from '../services/dialogueSpeakers.js';
import { DialogueResolver } from '../services/DialogueResolver.js';
import { IronGateValidator } from '../services/IronGateValidator.js';
import { appendTBReceipt } from '../services/ReceiptRenderer.js';
import { PlayerStateRepository } from '../database/repositories/PlayerStateRepository.js';
import { lockRun } from '../database/repositories/RunClock.js';
import { deleteCache } from '@las-flores/infra';
import { handleAlignmentSideEffects, handleBreakthroughSideEffects, handleJoinMystery } from './dialogue-side-effects.js';
import { handleLegacyChoiceIndex } from './dialogue-legacy.js';
import { mapDialogueWriteError } from './dialogue-errors.js';
import { findReachableChoice } from './dialogue-choice-validation.js';

/**
 * Handle POST /dialogue/:id/choose for chunk-based dialogue.
 * Validates the posted current_chunk_id against the player's cursor
 * (tree, revision, exact chunk) then scopes the choice lookup to the
 * server-side current_node_id using the effective (overlay-merged) node.
 * Supports both intra-chunk and chunk-boundary transitions.
 */
export async function handleChoose(req: any, res: any): Promise<any> {
  try {
    const { id } = req.params;
    const userId = req.userId!;
    const { current_chunk_id, choice_id, choiceIndex } = req.body;

    if (choiceIndex !== undefined && !current_chunk_id && !choice_id) {
      return await handleLegacyChoiceIndex(req, res, id, userId, choiceIndex);
    }

    if (!current_chunk_id || !choice_id) {
      return res.status(400).json({
        success: false,
        error: 'current_chunk_id and choice_id are required',
        timestamp: new Date().toISOString(),
      });
    }

    let currentChunk;
    try {
      currentChunk = await DialogueResolver.loadChunkNodesAndLeaves(current_chunk_id);
    } catch (err: any) {
      if (err?.message?.includes('not found')) {
        return res.status(404).json({
          success: false,
          error: 'chunk_not_found',
          timestamp: new Date().toISOString(),
        });
      }
      throw err;
    }

    // Validate client-supplied current_chunk_id against the player's cursor
    // BEFORE any leaf/intra dispatch. This binds the chunk (and its tree/rev)
    // to the active dialogue and pinned revision so a historical chunk id from
    // the same tree cannot cause a revision jump.
    const cursor = await PlayerStateRepository.getDialogueCursor(userId);
    if (currentChunk.tree_id && cursor?.active_dialogue_id !== currentChunk.tree_id) {
      return res.status(409).json({
        success: false,
        error: 'dialogue_tree_mismatch',
        timestamp: new Date().toISOString(),
      });
    }
    if (cursor?.pinned_tree_revision != null &&
        cursor.pinned_tree_revision !== 0 &&
        currentChunk.revision != null &&
        cursor.pinned_tree_revision !== currentChunk.revision) {
      return res.status(409).json({
        success: false,
        error: 'dialogue_revision_mismatch',
        timestamp: new Date().toISOString(),
      });
    }
    if (cursor?.current_chunk_id !== current_chunk_id) {
      return res.status(409).json({
        success: false,
        error: 'dialogue_chunk_mismatch',
        timestamp: new Date().toISOString(),
      });
    }

    const baseLeaves = currentChunk.leaves as Record<string, any>;
    const baseChunkNodes = currentChunk.nodes as Record<string, any>;

    // Resolve with overlays so that overlay-injected choices (e.g. mystery hooks)
    // are visible for matching. Scope lookup to server cursor's current_node_id
    // (prevents client from supplying a choice_id belonging to a different node).
    let effectiveNodes: Record<string, any> = baseChunkNodes;
    try {
      const resolved = await DialogueResolver.resolveChunkForUser(
        userId,
        current_chunk_id,
        currentChunk.chunk_key
      );
      effectiveNodes = resolved.mergedNodes || baseChunkNodes;
    } catch {
      // fall back to base; validation below will still use server cursor node
    }

    const currentNodeId = cursor?.current_node_id;
    const currentNode = currentNodeId ? effectiveNodes[currentNodeId] : null;
    // R12 / D2: choice-reachability validation BEFORE any effect processing.
    // This separable check is the direct precedent for SC-M3's new-backend
    // equivalent (roadmap.md SC-M3) — keep it extracted via
    // findReachableChoice rather than inlined (dialogue-choice-validation.ts).
    const matchedChoice = findReachableChoice(currentNode, choice_id);
    if (!matchedChoice) {
      return res.status(400).json({
        success: false,
        error: 'invalid_choice',
        timestamp: new Date().toISOString(),
      });
    }

    let leaf = baseLeaves[matchedChoice.next_node_id];
    if (!leaf && currentNodeId) {
      const cid = matchedChoice.id || choice_id;
      const scopedKey = `__leaf__:${currentNodeId}:${cid}`;
      leaf = baseLeaves[scopedKey];
    }
    if (!leaf) {
      const cid = matchedChoice.id || choice_id;
      leaf = findLeafByChoiceId(baseLeaves, cid);
    }

    if (!leaf) {
      return await handleIntraChunkChoice(id, userId, current_chunk_id, choice_id, matchedChoice, currentChunk, effectiveNodes, baseLeaves, cursor, res);
    }

    return await handleChunkBoundaryChoice(id, userId, current_chunk_id, choice_id, currentChunk, leaf, cursor, res, effectiveNodes);
  } catch (error: any) {
    const mapped = mapDialogueWriteError(error);
    if (mapped) {
      return res.status(mapped.status).json({ success: false, error: mapped.code, timestamp: new Date().toISOString() });
    }
    console.error('Dialogue choose error:', error);
    res.status(500).json({ success: false, error: 'Failed to process choice', timestamp: new Date().toISOString() });
  }
}

// ── intra-chunk navigation ─────────────────────────────────
async function handleIntraChunkChoice(
  dialogueId: string,
  userId: string,
  currentChunkId: string,
  choiceId: string,
  matchedChoice: any,
  currentChunk: any,
  effectiveNodes: Record<string, any>,
  baseLeaves: Record<string, any>,
  cursor: any,
  res: any
) {
  // matchedChoice passed from outer (already bound to cursor.current_node_id
  // via c.id === choiceId || c.next_node_id === choiceId). This keeps the
  // two choice-matching sites in sync for intra vs leaf and for repeated-id
  // protection. choiceId param is the client-supplied value (may be .id or
  // .next_node_id form) and is echoed for API contract / telemetry.
  if (!matchedChoice) {
    return res.status(400).json({
      success: false,
      error: 'invalid_choice',
      timestamp: new Date().toISOString(),
    });
  }

  const currentNodeId = cursor?.current_node_id;

  // processChoiceInTransaction owns the transaction.
  const choiceResult: ProcessChoiceResult = await processChoiceInTransaction(
    userId, dialogueId, 0, matchedChoice, currentNodeId, effectiveNodes
  );

  if (!choiceResult.success) {
    return sendChoiceError(res, choiceResult.error);
  }

  const nextNodeId = matchedChoice.next_node_id;
  const nextNode = effectiveNodes[nextNodeId] ?? null;
  const isEnd = !nextNode || (nextNode as any).is_end === true || (!(nextNode as any).choices || (nextNode as any).choices.length === 0);
  const nextChoices = isEnd ? [] : await filterChoices((nextNode as any)?.choices || [], userId, (nextNode as any)?.speaker_id);
  const tbCursor = await PlayerStateRepository.getDialogueCursor(userId);

  emitIntraChunkTelemetry(userId, dialogueId, choiceId, currentChunkId, choiceResult);
  emitIntraChunkSideEffects(userId, dialogueId, choiceId, choiceResult);

  // intra path: scan effective (overlay-merged) for join_mystery too, for consistency with boundary
  let allChoices: any[] = [];
  for (const node of Object.values(effectiveNodes)) {
    if (node && Array.isArray((node as any).choices)) {
      allChoices = allChoices.concat((node as any).choices);
    }
  }
  await handleJoinMystery(allChoices, matchedChoice.id, userId);

  const intraChunkPayload: ChunkPayload = {
    id: currentChunk.id,
    chunk_key: currentChunk.chunk_key,
    nodes: effectiveNodes,
    leaves: baseLeaves,
  };

  const speakers = await resolveChunkSpeakers(effectiveNodes);

  return res.json(
    buildChooseResponse(
      dialogueId, choiceId, intraChunkPayload, currentChunkId, nextNodeId,
      nextChoices, isEnd, choiceResult.timeBlocksSpent ?? 0,
      tbCursor?.time_blocks ?? 0, null,
      choiceResult.unlockedVaultItem ?? null,
      choiceResult.mysterySolveStatus ?? null,
      choiceResult.alignmentChange ?? null, false,
      speakers
    )
  );
}

export function findLeafByChoiceId(leaves: Record<string, any>, choiceId: string): any | undefined {
  const suffix = `:${choiceId}`;
  for (const [key, leaf] of Object.entries(leaves)) {
    if (key.endsWith(suffix)) return leaf;
  }
  return undefined;
}

function sendChoiceError(res: any, error: string | undefined) {
  const errorStatusMap: Record<string, number> = {
    insufficient_time_blocks: 403,
    invalid_vault_item: 400,
  };
  return res.status(errorStatusMap[error ?? ''] ?? 400).json({
    success: false,
    error,
    timestamp: new Date().toISOString(),
  });
}

function emitIntraChunkTelemetry(
  userId: string, dialogueId: string, choiceId: string,
  currentChunkId: string, choiceResult: ProcessChoiceResult
) {
  if (choiceResult.timeBlocksSpent && choiceResult.timeBlocksSpent > 0) {
    queryOLAP(
      `INSERT INTO player_events (id, user_id, event_type, event_data, time_blocks_cost)
       VALUES (gen_random_uuid(), $1, 'dialogue_choice', $2, $3)`,
      [
        userId,
        JSON.stringify({
          dialogue_tree_id: dialogueId,
          choice_id: choiceId,
          chunk_id: currentChunkId,
          is_chunk_boundary_crossing: false,
          leaf_type: 'FREE',
        }),
        choiceResult.timeBlocksSpent,
      ]
    );
  }

  if (choiceResult.unlockedVaultItem) {
    deleteCache(`user:vault:${userId}`);
    queryOLAP(
      `INSERT INTO player_events (id, user_id, event_type, event_data)
       VALUES (gen_random_uuid(), $1, 'vault_item_unlocked', $2)`,
      [userId, JSON.stringify({ itemId: choiceResult.unlockedVaultItem.id })]
    );
  }

  if (choiceResult.grantedCredits) {
    queryOLAP(
      `INSERT INTO player_events (id, user_id, event_type, event_data)
       VALUES (gen_random_uuid(), $1, 'credits_granted', $2)`,
      [userId, JSON.stringify(choiceResult.grantedCredits)]
    );
  }

  if (choiceResult.grantedItem) {
    queryOLAP(
      `INSERT INTO player_events (id, user_id, event_type, event_data)
       VALUES (gen_random_uuid(), $1, 'item_granted', $2)`,
      [userId, JSON.stringify(choiceResult.grantedItem)]
    );
  }
}

async function emitIntraChunkSideEffects(
  userId: string, dialogueId: string, choiceId: string,
  choiceResult: ProcessChoiceResult
) {
  if (choiceResult.alignmentChange) {
    await handleAlignmentSideEffects(userId, choiceResult.alignmentChange, choiceId, dialogueId);
  }
  if (choiceResult.breakthrough && choiceResult.breakthrough.kind !== 'unrelated') {
    await handleBreakthroughSideEffects(userId, choiceResult.breakthrough);
  }
}

async function resolveBoundaryTargetSpeaker(
  userId: string,
  treeId: string,
  treeRevision: number,
  targetChunkKey: string,
  leaf: any,
  res: any
): Promise<{ targetSpeakerId?: string; responded: boolean }> {
  const needsTargetSpeaker =
    leaf.type === 'GUARDED' &&
    (
      (leaf.choice_effects?.relationship_effect && !leaf.choice_effects.relationship_effect.target_character_id) ||
      (leaf.effects?.relationship_effect && !leaf.effects.relationship_effect.target_character_id)
    );
  if (!needsTargetSpeaker) {
    return { targetSpeakerId: leaf.target_speaker_id, responded: false };
  }
  try {
    const resolved = await DialogueResolver.resolveNextChunk(
      userId, targetChunkKey, treeId, treeRevision
    );
    const effectiveSpeakerId =
      resolved.mergedNodes?.[resolved.currentNodeId]?.speaker_id ?? leaf.target_speaker_id;
    return { targetSpeakerId: effectiveSpeakerId, responded: false };
  } catch (err: any) {
    if (err.message && err.message.includes('not found')) {
      res.status(404).json({
        success: false,
        error: 'chunk_not_found',
        timestamp: new Date().toISOString(),
      });
      return { responded: true };
    }
    throw err;
  }
}

// ── chunk-boundary crossing ────────────────────────────────
async function handleChunkBoundaryChoice(
  dialogueId: string,
  userId: string,
  currentChunkId: string,
  choiceId: string,
  currentChunk: any,
  leaf: any,
  cursor: any,
  res: any,
  effectiveSourceNodes?: Record<string, any>
) {
  // Guard before validation: a chunk with no tree ID can never match the
  // player's active tree, so return dialogue_tree_mismatch without paying for
  // (and having side effects from) IronGateValidator.validateChoice first.
  const treeId = currentChunk.tree_id as string | undefined;
  if (!treeId) {
    return res.status(409).json({
      success: false,
      error: 'dialogue_tree_mismatch',
      timestamp: new Date().toISOString(),
    });
  }

  const targetChunkKey = leaf.target_chunk as string;

  // Early validation already enforced tree/rev/current_chunk match. Prefer the
  // player's nonzero pinned revision; a 0 pin is the legacy/unset sentinel (see
  // migration 093's DEFAULT 0 and initDialogueChunkState's
  // "0 means don't change the pin" CASE), not a real pin, so those sessions fall
  // back to the validated chunk's revision. Sending revision 0 instead would make
  // the boundary load stale pre-compile content — or 404 outright — after
  // validateChoice has already committed guarded effects.
  const treeRevision = (cursor?.pinned_tree_revision != null && cursor.pinned_tree_revision !== 0)
    ? cursor.pinned_tree_revision
    : currentChunk.revision ?? 0;

  const { targetSpeakerId, responded } = await resolveBoundaryTargetSpeaker(
    userId, treeId, treeRevision, targetChunkKey, leaf, res
  );
  if (responded) return;

  const validationResult = await IronGateValidator.validateChoice(
    userId, currentChunkId, choiceId, leaf, targetSpeakerId
  );

  if (!validationResult.success) {
    return sendValidationError(res, validationResult.error);
  }

  const tbDeducted = validationResult.tbDeducted ?? 0;

  let resolvedNextChunk;
  try {
    resolvedNextChunk = await DialogueResolver.resolveNextChunk(
      userId, targetChunkKey, treeId, treeRevision
    );
  } catch (err: any) {
    if (err.message && err.message.includes('not found')) {
      return res.status(404).json({
        success: false,
        error: 'chunk_not_found',
        timestamp: new Date().toISOString(),
      });
    }
    throw err;
  }

  const nextChunkId = resolvedNextChunk.chunk.id;
  const nextNodeId = resolvedNextChunk.currentNodeId;
  const isChunkBoundaryCrossing = nextChunkId !== currentChunkId;

  const { mergedNodes: finalNodes, receiptString } = applyTBReceipt(
    resolvedNextChunk.mergedNodes, nextNodeId, tbDeducted
  );

  const nextNode = finalNodes[nextNodeId];

  await persistChunkBoundaryState(
    userId, currentChunk.tree_id, nextNodeId, nextChunkId, choiceId, currentChunkId, leaf.type === 'FREE'
  );

  await handleChunkBoundarySideEffects(
    userId, choiceId, dialogueId,
    validationResult.alignmentChange,
    validationResult.breakthroughStatus,
    (effectiveSourceNodes || currentChunk.nodes) as Record<string, any>
  );

  const isEnd = !nextNode || nextNode.is_end === true || (!nextNode?.choices || nextNode.choices.length === 0);
  const nextChoices = isEnd ? [] : await filterChoices(nextNode?.choices || [], userId, nextNode?.speaker_id);
  const tbCursor = await PlayerStateRepository.getDialogueCursor(userId);

  const mysterySolveStatus = buildMysterySolveStatus(validationResult.breakthroughStatus);

  await recordPostChoiceTelemetry(
    userId, dialogueId, choiceId, currentChunkId,
    isChunkBoundaryCrossing, leaf.type as 'FREE' | 'GUARDED',
    tbDeducted
  );

  const nextChunkPayload: ChunkPayload = {
    id: resolvedNextChunk.chunk.id,
    chunk_key: resolvedNextChunk.chunk.chunk_key,
    nodes: finalNodes,
    leaves: resolvedNextChunk.chunk.leaves,
  };

  const speakers = await resolveChunkSpeakers(finalNodes);

  return res.json(
    buildChooseResponse(
      dialogueId, choiceId, nextChunkPayload, nextChunkId, nextNodeId,
      nextChoices, isEnd, tbDeducted,
      tbCursor?.time_blocks ?? 0, receiptString, null,
      mysterySolveStatus, validationResult.alignmentChange ?? null,
      isChunkBoundaryCrossing, speakers
    )
  );
}

function sendValidationError(res: any, error: string | undefined) {
  if (error === 'insufficient_time_blocks') {
    return res.status(403).json({ success: false, error: 'insufficient_time_blocks', timestamp: new Date().toISOString() });
  }
  if (error === 'mystery_not_eligible') {
    return res.status(400).json({ success: false, error: 'mystery_not_eligible', timestamp: new Date().toISOString() });
  }
  if (error === 'invalid_vault_item') {
    return res.status(400).json({ success: false, error: 'invalid_vault_item', timestamp: new Date().toISOString() });
  }
  return res.status(400).json({ success: false, error: error ?? 'validation_failed', timestamp: new Date().toISOString() });
}

function applyTBReceipt(mergedNodes: Record<string, any>, nextNodeId: string, tbDeducted: number) {
  let finalNodes = { ...mergedNodes };
  let receiptString: string | null = null;
  if (tbDeducted > 0 && finalNodes[nextNodeId]) {
    const annotatedNode = appendTBReceipt(finalNodes[nextNodeId], tbDeducted);
    finalNodes = { ...finalNodes, [nextNodeId]: annotatedNode };
    const receiptMatch = (annotatedNode.thought ?? '').match(/\[TB EXPENDED: \d+ — [^\]]+\]/);
    receiptString = receiptMatch ? receiptMatch[0] : null;
  }
  return { mergedNodes: finalNodes, receiptString };
}

/**
 * Persist the post-boundary cursor state (player_states + player_dialogue_states).
 * Called after a successful chunk-boundary choice. Writes both the logical
 * node and the owning chunk id atomically.
 * `checkRun`: a FREE leaf reaches this as its first write. A GUARDED one already checked the run, and may have ended it.
 */
export async function persistChunkBoundaryState(
  userId: string, treeId: string, nextNodeId: string,
  nextChunkId: string, choiceId: string, currentChunkId: string, checkRun = false
) {
  // `active_dialogue_id` is FK-constrained to dialogue_trees(id), but the route's
  // `:id` (`dialogueId` from handleChoose) is the *chunk* id the client posts as
  // /dialogue/<chunk-id>/choose — never a dialogue_trees id. Persist the owning
  // tree (dialogue_chunks.tree_id) for both cursor writes so the FK holds and
  // `player_dialogue_states` matches the row seeded at dialogue start. Writing
  // the chunk id here is exactly what produced the uncaught
  // `player_states_active_dialogue_id_fkey` violation on chunk-boundary crossings.
  await withOLTPTransaction(async (client) => {
    if (checkRun) await lockRun(client, userId);
    await PlayerStateRepository.setDialogueCursor(client, userId, nextNodeId, treeId);
    await PlayerStateRepository.setDialogueChunkCursor(
      client, userId, treeId, nextChunkId, nextNodeId,
      { choice_id: choiceId, chunk_id: currentChunkId, timestamp: new Date().toISOString() }
    );
  });
}

async function handleChunkBoundarySideEffects(
  userId: string, choiceId: string, dialogueId: string,
  alignmentChange: any, breakthrough: any, chunkNodes: Record<string, any>
) {
  await handleAlignmentSideEffects(userId, alignmentChange, choiceId, dialogueId);
  await handleBreakthroughSideEffects(userId, breakthrough);

  let allChoices: any[] = [];
  for (const node of Object.values(chunkNodes)) {
    if (node && Array.isArray((node as any).choices)) {
      allChoices = allChoices.concat((node as any).choices);
    }
  }
  await handleJoinMystery(allChoices, choiceId, userId);
}

function buildMysterySolveStatus(breakthrough: any) {
  if (!breakthrough) return null;
  return {
    mysteryId: breakthrough.mysteryId,
    isBreakthrough: breakthrough.kind === 'winner',
    kind: breakthrough.kind,
  };
}

// ── shared telemetry ───────────────────────────────────────
async function recordPostChoiceTelemetry(
  userId: string, dialogueId: string, choiceId: string,
  chunkId: string, isChunkBoundaryCrossing: boolean,
  leafType: 'FREE' | 'GUARDED', tbDeducted: number
) {
  queryOLAP(
    `INSERT INTO player_events (id, user_id, event_type, event_data, time_blocks_cost)
     VALUES (gen_random_uuid(), $1, 'dialogue_choice', $2, $3)`,
    [
      userId,
      JSON.stringify(buildChoiceTelemetryEventData(dialogueId, choiceId, chunkId, isChunkBoundaryCrossing, leafType)),
      tbDeducted,
    ]
  );
}
