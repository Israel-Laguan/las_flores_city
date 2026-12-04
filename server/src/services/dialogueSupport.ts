// Legacy-DB dialogue support still used by live routes (comms, archive). Extracted from
// routes/dialogue-helpers.ts (SC-E9 P0b) so the legacy dialogue routes can be deleted without it.
import { queryOLTP } from '@las-flores/infra';
import { PlayerStateRepository } from '../database/repositories/PlayerStateRepository.js';
import {
  applyLegacyRelationshipChange,
  applyRelationshipDelta,
  getRelationshipForFilter,
} from '../database/repositories/RelationshipRepository.js';
import type {
  PlayerConditionState,
  RelationshipConditionState,
  RelationshipStateByTarget,
  RelationshipSnapshot,
} from '@las-flores/shared';
import { choicePassesFilters, relationshipPassesFilters } from '@las-flores/shared';

/** Map a canonical relationship snapshot into the gate evaluator's shape. */
export function snapshotToConditionState(
  snapshot: RelationshipSnapshot | null
): RelationshipConditionState | null {
  if (!snapshot) return null;
  return {
    axes: { ...snapshot.axes },
    bond: snapshot.bondLevel,
    vibe: snapshot.dailyVibe,
    romance: snapshot.romanceLevel,
    friendship: snapshot.friendshipLevel,
    status: snapshot.status,
    flags: snapshot.flags ?? {},
    memory: snapshot.memory ?? {},
  };
}

/**
 * Build a per-target `{ characterId: RelationshipConditionState | null }` map
 * for all targets referenced by the choices (default target + any gate
 * `target_character_id` overrides), issuing one read-only pool query per
 * distinct target. Mirrors how `filterChoices` keeps all relationship I/O
 * in a single batch so per-choice gates never issue N+1 queries.
 */
export async function buildRelationshipStateMap(
  userId: string,
  defaultTargetId: string,
  choices: any[]
): Promise<RelationshipStateByTarget> {
  const ids = new Set<string>([defaultTargetId]);
  for (const choice of choices ?? []) {
    const req = choice?.required_relationship?.target_character_id;
    const hid = choice?.hidden_if_relationship?.target_character_id;
    if (req) ids.add(req);
    if (hid) ids.add(hid);
  }
  const map: RelationshipStateByTarget = {};
  await Promise.all(
    [...ids].map(async (id) => {
      const snap = await getRelationshipForFilter(userId, id);
      map[id] = snapshotToConditionState(snap);
    })
  );
  return map;
}

/** Apply a canonical relationship effect to the node's speaking character. */
export async function applyRelationshipEffect(
  client: any,
  userId: string,
  characterId: string | undefined,
  effect: any,
  markInteraction = true
): Promise<void> {
  if (!effect) return;
  // Cross-character writes (e.g. Wen's trees mutating Layla's row) override
  // the speaking-character default via the delta's target_character_id.
  const targetId = effect.target_character_id ?? characterId;
  if (!targetId) return;
  await applyRelationshipDelta(client, userId, targetId, effect, { markInteraction });
}

export async function getSpeaker(speakerId: string) {
  const result = await queryOLTP(
    'SELECT id, name, title, avatar_url FROM characters WHERE id = $1',
    [speakerId]
  );
  return result.rows.length > 0 ? result.rows[0] : null;
}

/**
 * Check whether the player's current `story_beat` satisfies a
 * dialogue tree's `metadata.required_story_beat` gate.
 *
 * Mirrors the scene-gate logic in `server/src/routes/location.ts:265-271`:
 *  - undefined / null → always visible (backwards-compatible default)
 *  - string → must equal the player's current beat
 *  - string[] → player must be in the allowed set
 *
 * Exported so dialogue-tree and chunk-level gating can share one
 * implementation, and so property tests can drive it directly.
 */
export function isStoryBeatAllowed(
  required: unknown,
  playerStoryBeat: string
): boolean {
  if (required === undefined || required === null) return true;
  if (Array.isArray(required)) {
    return required.includes(playerStoryBeat);
  }
  if (typeof required === 'string') {
    return required === playerStoryBeat;
  }
  // Defensive: any other type fails closed.
  return false;
}

export async function filterChoices(
  choices: any[],
  userId: string,
  relationshipTargetId?: string,
  relStateCache?: RelationshipStateByTarget
) {
  if (!choices || choices.length === 0) return [];

  const player = await PlayerStateRepository.getForChoiceFilter(userId);
  if (!player) return choices;

  // Single source of truth: shared choicePassesFilters evaluates
  // boolean flags (presence), categorical state (string ===), and
  // numeric stats (op:number) across required_*/hidden_if_* plus the
  // time_block_cost credit gate. Replaces the prior boolean-only ===
  // loop that could not match "gt:50"-style numeric thresholds.
  const playerState: PlayerConditionState = {
    flags: player.flags || {},
    state: player.state || {},
    stats: player.stats || {},
    timeBlocks: player.time_blocks || 0,
  };

  // M48: load the target character's relationship state once (read-only
  // pool query) and evaluate the new relationship/posture gates against it.
  const relStateByTarget: any =
    relStateCache ??
    (relationshipTargetId ? await buildRelationshipStateMap(userId, relationshipTargetId, choices) : {});

  return choices.filter(
    (choice: any) =>
      choicePassesFilters(choice, playerState) &&
      relationshipPassesFilters(choice, relStateByTarget, relationshipTargetId)
  );
}

export async function processRelationshipChange(
  client: any,
  userId: string,
  speakerId: string,
  stat: string,
  amount: number
): Promise<void> {
  await applyLegacyRelationshipChange(client, userId, speakerId, stat as 'friendship' | 'romance', amount);
}

export async function initializeDialogueState(client: any, userId: string, dialogueId: string, rootNodeId: string, pinnedTreeRevision: number = 0) {
  await PlayerStateRepository.setDialogueCursor(client, userId, rootNodeId, dialogueId);

  await client.query(
    `INSERT INTO player_dialogue_states (user_id, dialogue_tree_id, current_node_id, choices_made, pinned_tree_revision)
     VALUES ($1, $2, $3, '[]', $4)
     ON CONFLICT (user_id, dialogue_tree_id) DO UPDATE SET
       current_node_id = EXCLUDED.current_node_id,
       current_chunk_id = NULL,
       choices_made = '[]',
       started_at = NOW(),
       pinned_tree_revision = EXCLUDED.pinned_tree_revision`,
    [userId, dialogueId, rootNodeId, pinnedTreeRevision]
  );
}
