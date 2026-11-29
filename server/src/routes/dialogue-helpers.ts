import { queryOLTP, withOLTPTransaction, queryContent } from '@las-flores/infra';
import { DialogueResolver } from '../services/DialogueResolver.js';
import {
  processBreakthroughSolve,
  type BreakthroughResult,
} from './dialogue-breakthrough-helpers.js';
import { PlayerStateRepository } from '../database/repositories/PlayerStateRepository.js';
import {
  applyLegacyRelationshipChange,
  applyRelationshipDelta,
  getRelationshipForFilter,
  getRelationshipUpdatedAts,
} from '../database/repositories/RelationshipRepository.js';
import type {
  DialogueChoice,
  PlayerConditionState,
  RelationshipConditionState,
  RelationshipStateByTarget,
  RelationshipSnapshot,
} from '@las-flores/shared';
import {
  choicePassesFilters,
  metadataConditionsPass,
  relationshipPassesFilters,
} from '@las-flores/shared';
import { fetchNodesFromContentUrl } from '../services/contentFetch.js';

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
 * The result of `resolveDialogueTree`. `tree` is the selected dialogue tree
 * (or null when no eligible tree is found); `relVersions` captures the
 * `user_relationships.updated_at` version for every character whose
 * relationship row was read while evaluating tree-metadata gates. The
 * dialogue start flow revalidates these versions under the player lock so a
 * concurrent relationship update cannot let stale relationship-gated root
 * effects apply against a no-longer-eligible tree.
 */
export interface ResolvedDialogueTree {
  tree: {
    id: string;
    name: string;
    description: string | null;
    start_node_id: string;
    metadata: any;
    content_url: string | null;
    nodes: Record<string, any>;
  } | null;
  relVersions: Record<string, Date | null>;
}

/**
 * Revalidate relationship versions captured during `resolveDialogueTree`
 * against the rows visible inside the player FOR UPDATE transaction. Throws
 * (retryable) when any version differs, indicating a concurrent relationship
 * update invalidated the tree selection. Called by the dialogue start flow
 * after `lockDialogueCursor` and before cursor initialization / root effects.
 * No-op when no character had a relationship read (anonymous or ungated).
 */
export async function validateRelationshipVersions(
  client: any,
  userId: string,
  relVersions: Record<string, Date | null>
): Promise<void> {
  const characterIds = Object.keys(relVersions);
  if (characterIds.length === 0) return;
  const currentVersions = await getRelationshipUpdatedAts(client, userId, characterIds);
  for (const [characterId, capturedAt] of Object.entries(relVersions)) {
    const currentAt = currentVersions[characterId] ?? null;
    if ((currentAt?.getTime() ?? -1) !== (capturedAt?.getTime() ?? -1)) {
      throw new Error(
        'dialogue start relationship version mismatch during start (relationship race); aborting to avoid applying stale relationship-gated root effects'
      );
    }
  }
}

export interface UserResolutionContext {
  alignment: 'neutral' | 'loyalist' | 'fugitive';
  storyBeat: string;
  investigatingMysteryIds: string[];
  isNsfwUnlocked: boolean;
  activeMysteryIds: string[];
  flags: Record<string, boolean>;
  state: Record<string, string>;
  stats: Record<string, number>;
  timeBlocks: number;
}

export async function captureUserResolutionContext(userId: string): Promise<UserResolutionContext> {
  const [stateRes, mystRes, nsfwRes, activeRes] = await Promise.all([
    queryOLTP<{ alignment: string | null; story_beat: string | null; flags: Record<string, boolean>; state: Record<string, string>; stats: Record<string, number>; time_blocks: number }>(
      `SELECT alignment, story_beat, flags, state, stats, time_blocks FROM player_states WHERE user_id = $1`,
      [userId]
    ),
    queryOLTP<{ mystery_id: string }>(
      `SELECT mystery_id FROM player_mysteries WHERE user_id = $1 AND status = 'INVESTIGATING'`,
      [userId]
    ),
    queryOLTP<{ is_nsfw_unlocked: boolean | null }>(
      `SELECT is_nsfw_unlocked FROM user_entitlements WHERE user_id = $1`,
      [userId]
    ),
    queryContent<{ id: string }>(
      `SELECT id FROM mysteries WHERE status = 'ACTIVE'`
    ),
  ]);
  return {
    alignment: (stateRes.rows[0]?.alignment as 'neutral' | 'loyalist' | 'fugitive') ?? 'neutral',
    storyBeat: stateRes.rows[0]?.story_beat || 'prologue',
    investigatingMysteryIds: mystRes.rows.map((r) => r.mystery_id).sort(),
    isNsfwUnlocked: !!nsfwRes.rows[0]?.is_nsfw_unlocked,
    activeMysteryIds: activeRes.rows.map((r) => r.id).sort(),
    flags: stateRes.rows[0]?.flags ?? {},
    state: stateRes.rows[0]?.state ?? {},
    stats: stateRes.rows[0]?.stats ?? {},
    timeBlocks: stateRes.rows[0]?.time_blocks ?? 0,
  };
}

export async function getCurrentResolutionContext(
  client: any,
  userId: string
): Promise<UserResolutionContext> {
  const [stateRes, mystRes, nsfwRes, activeRes] = await Promise.all([
    client.query(
      `SELECT alignment, COALESCE(story_beat, 'prologue') as story_beat, flags, state, stats, time_blocks FROM player_states WHERE user_id = $1`,
      [userId]
    ),
    client.query(
      `SELECT mystery_id FROM player_mysteries WHERE user_id = $1 AND status = 'INVESTIGATING' ORDER BY mystery_id`,
      [userId]
    ),
    client.query(
      `SELECT COALESCE(is_nsfw_unlocked, false) as is_nsfw_unlocked FROM user_entitlements WHERE user_id = $1`,
      [userId]
    ),
    queryContent<{ id: string }>(`SELECT id FROM mysteries WHERE status = 'ACTIVE'`),
  ]);
  return {
    alignment: (stateRes.rows[0]?.alignment as 'neutral' | 'loyalist' | 'fugitive') ?? 'neutral',
    storyBeat: stateRes.rows[0]?.story_beat || 'prologue',
    investigatingMysteryIds: mystRes.rows.map((r: any) => r.mystery_id).sort(),
    isNsfwUnlocked: !!nsfwRes.rows[0]?.is_nsfw_unlocked,
    activeMysteryIds: activeRes.rows.map((r: any) => r.id).sort(),
    flags: stateRes.rows[0]?.flags ?? {},
    state: stateRes.rows[0]?.state ?? {},
    stats: stateRes.rows[0]?.stats ?? {},
    timeBlocks: stateRes.rows[0]?.time_blocks ?? 0,
  };
}

export function resolutionContextsMatch(a: UserResolutionContext, b: UserResolutionContext): boolean {
  return (
    a.alignment === b.alignment &&
    a.storyBeat === b.storyBeat &&
    JSON.stringify(a.investigatingMysteryIds) === JSON.stringify(b.investigatingMysteryIds) &&
    a.isNsfwUnlocked === b.isNsfwUnlocked &&
    JSON.stringify(a.activeMysteryIds) === JSON.stringify(b.activeMysteryIds) &&
    JSON.stringify(a.flags) === JSON.stringify(b.flags) &&
    JSON.stringify(a.state) === JSON.stringify(b.state) &&
    JSON.stringify(a.stats) === JSON.stringify(b.stats) &&
    a.timeBlocks === b.timeBlocks
  );
}

/**
 * Build a per-target `{ characterId: RelationshipConditionState | null }` map
 * for all targets referenced by the choices (default target + any gate
 * `target_character_id` overrides), issuing one read-only pool query per
 * distinct target. Mirrors how `filterChoices` keeps all relationship I/O
 * in a single batch so per-choice gates never issue N+1 queries.
 */
async function buildRelationshipStateMap(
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

/**
 * M32/M23: load a dialogue tree's row (without the dropped `nodes` JSONB
 * column) and hydrate its node map from the CDN via `content_url`. Returns
 * the row augmented with `nodes`, or null if the row is missing / has no
 * reachable blob. This is the replacement for reading `dialogue_trees.nodes`
 * directly in SQL.
 */
async function loadTreeWithNodes(treeId: string): Promise<{
  id: string;
  name: string;
  description: string | null;
  start_node_id: string;
  metadata: any;
  content_url: string | null;
  nodes: Record<string, any>;
} | null> {
  const result = await queryOLTP<{
    id: string;
    name: string;
    description: string | null;
    start_node_id: string;
    metadata: any;
    content_url: string | null;
  }>(
    `SELECT id, name, description, start_node_id, metadata, content_url
     FROM dialogue_trees WHERE id = $1`,
    [treeId]
  );
  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  if (!row.content_url) return null;
  const nodes = await fetchNodesFromContentUrl(row.content_url, {});
  if (!nodes || Object.keys(nodes).length === 0) return null;
  return { ...row, nodes };
}

// ============================================================
// Shared effect application pipeline
// ============================================================

/**
 * Apply EffectsSchema-validated effects to player_states atomically.
 * Reused by both the dialogue-choice path (recordChoiceAndEffects)
 * and the guarded-leaf path (IronGateValidator._validateEffects).
 */
export async function applyEffects(
  client: any,
  userId: string,
  effects: any
): Promise<void> {
  if (!effects) return;

  if (effects.flag_set && Object.keys(effects.flag_set).length > 0) {
    await PlayerStateRepository.mergeFlags(client, userId, effects.flag_set);
  }
  if (effects.state_set && Object.keys(effects.state_set).length > 0) {
    // Replace special "NOW" marker with current ISO timestamp for relationship tracking.
    const stateWithTimestamps: Record<string, string> = Object.fromEntries(
      Object.entries(effects.state_set).map(([key, value]) => [
        key,
        value === 'NOW' ? new Date().toISOString() : String(value),
      ])
    );
    await PlayerStateRepository.mergeState(client, userId, stateWithTimestamps);
  }
  if (effects.stat_set && Object.keys(effects.stat_set).length > 0) {
    await PlayerStateRepository.mergeStatsClamped(client, userId, effects.stat_set);
  }
  if (effects.story_beat) {
    await PlayerStateRepository.setStoryBeat(client, userId, effects.story_beat);
  }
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

/* eslint-disable max-lines -- dialogue route helpers are cohesively grouped in one module */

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

/**
 * Resolve which dialogue tree to start for a given (characterId, sceneId).
 *
 * Beat gating: if the candidate tree carries
 * `metadata.required_story_beat`, the player's `story_beat` must
 * satisfy it (string equality, or membership if the requirement is
 * a list). Trees without the gate are returned for any beat.
 *
 * Two query paths:
 *  1. Scene-scoped: a tree explicitly attached to the scene.
 *  2. Fallback: any tree whose start node has the speaker — used
 *     for tests and for characters whose scene mapping is sparse.
 *
 * Both paths apply the same gate so a pre-gate player never
 * reaches a gated tree via either route.
 */
export async function resolveDialogueTree(
  characterId: string,
  sceneId: string,
  userId?: string
): Promise<ResolvedDialogueTree> {
  // Fetch the player's story beat up-front so we can apply the
  // gate on both the scene-scoped and the fallback queries.
  // Mirrors `location.ts:251-252`: default to 'prologue' if the
  // player has no row yet (e.g. mid-onboarding).
  let storyBeat = 'prologue';
  // Build a typed condition snapshot (flags/state/stats) for both
  // the story-beat gate and the metadata.required_* stat/state gate.
  // Empty when there is no user / no player row yet (anonymous
  // resolution skips stat gating — a stat gate can't be satisfied
  // without a player, but trees without required_* metadata still
  // resolve, preserving prior no-userId behavior).
  let playerCondition: PlayerConditionState = { flags: {}, state: {}, stats: {}, timeBlocks: 0 };
  if (userId) {
    const playerRow = await PlayerStateRepository.getFullState(userId);
    storyBeat = playerRow?.story_beat || 'prologue';
    if (playerRow) {
      playerCondition = {
        flags: playerRow.flags || {},
        state: playerRow.state || {},
        stats: playerRow.stats || {},
        timeBlocks: playerRow.time_blocks || 0,
      };
    }
  }

  // M48: lazily populate relationship state per target character so
  // metadata-level relationship gates can be evaluated. A tree about
  // character A can carry metadata gates checking character B's
  // relationship state via target_character_id overrides, so we seed
  // with the speaker and then augment with any metadata targets as we
  // iterate candidate trees.
  const relStateByTarget: RelationshipStateByTarget = {};
  // M48+M?: capture the `user_relationships.updated_at` version for each
  // character whose row we read for tree-metadata gates, so the dialogue
  // start flow can detect a concurrent relationship update that would
  // invalidate the gate-based selection (see `validateRelationshipVersions`).
  const relVersions: Record<string, Date | null> = {};
  const ensureRelState = async (targetId: string) => {
    if (!userId || !targetId || relStateByTarget[targetId]) return;
    const snap = await getRelationshipForFilter(userId, targetId);
    relStateByTarget[targetId] = snapshotToConditionState(snap);
    // Normalize legacy NULL updated_at to epoch so it matches
    // getRelationshipUpdatedAts' COALESCE sentinel; missing rows stay null
    // so deletion (null → missing) is detectable as a race.
    relVersions[targetId] = snap ? (snap.updatedAt ?? new Date(0)) : null;
  };
  if (characterId) await ensureRelState(characterId);

  // Fetch all scene-scoped candidates first (no LIMIT 1), then
  // evaluate gates in Node so an ineligible LIMIT-1 row cannot
  // prevent an eligible alternative from being considered.
  // Preserve the scene's configured ordering by joining
  // `s.available_dialogues` WITH ORDINALITY and ordering by that
  // position — PostgreSQL does not guarantee row order without an
  // explicit ORDER BY, so without this identical player state could
  // start different trees when a scene lists multiple eligible
  // dialogues for the same character.
  const sceneResult = await queryOLTP<{ dialogue_id: string }>(
    `SELECT ad.dialogue_id
     FROM scenes s
     JOIN LATERAL unnest(s.available_dialogues) WITH ORDINALITY AS ad(dialogue_id, ord) ON true
     WHERE s.id = $1
     ORDER BY ad.ord`,
    [sceneId]
  );

  for (const { dialogue_id } of sceneResult.rows) {
    const tree = await loadTreeWithNodes(dialogue_id);
    if (!tree) continue;
    const hasSpeaker = Object.values(tree.nodes).some(
      (n: any) => n && n.speaker_id === characterId
    );
    if (!hasSpeaker) continue;
    const metaTarget = tree.metadata?.required_relationship?.target_character_id
      ?? tree.metadata?.hidden_if_relationship?.target_character_id;
    if (metaTarget) await ensureRelState(metaTarget);
    if (
      isStoryBeatAllowed(tree.metadata?.required_story_beat, storyBeat) &&
      metadataConditionsPass(tree.metadata, playerCondition, relStateByTarget, characterId)
    ) {
      return { tree, relVersions };
    }
    // Gated: continue to the next candidate; only fall through
    // to the fallback if no scene-scoped tree passes all gates.
  }

  // Also include trees with NULL character_id (scene/onboarding-scoped trees
  // whose speaker is encoded in CDN node maps, not the FK). Migration 057
  // left character_id nullable without backfilling, so a speaker-based
  // fallback is required to find these trees.
  const fallbackResult = await queryOLTP<{ id: string; scene_id: string | null; character_id: string | null }>(
    `SELECT id, scene_id, character_id FROM dialogue_trees
      WHERE character_id = $1
         OR (character_id IS NULL AND (scene_id = $2
             OR (scene_id IS NULL AND dialogue_scope IN ('onboarding', 'system'))))
      ORDER BY created_at ASC, id ASC
      LIMIT 10`,
    [characterId, sceneId]
  );

  for (const { id, scene_id, character_id } of fallbackResult.rows) {
    const tree = await loadTreeWithNodes(id);
    if (!tree) continue;
    // Both character-owned trees (character_id = $1) and scene-scoped
    // (nullable character_id) trees may be narrator- or system-rooted, so
    // accept any tree carrying the speaker in its node map — mirroring the
    // scene-mapped path above.
    const hasSpeaker = Object.values(tree.nodes).some(
      (n: any) => n && n.speaker_id === characterId
    );
    const startNode = tree.nodes[tree.start_node_id];
    const startMatch = startNode && startNode.speaker_id === characterId;
    if (!(startMatch || (character_id === characterId && hasSpeaker) || (character_id == null && scene_id === sceneId && hasSpeaker))) continue;
    const metaTarget = tree.metadata?.required_relationship?.target_character_id
      ?? tree.metadata?.hidden_if_relationship?.target_character_id;
    if (metaTarget) await ensureRelState(metaTarget);
    if (
      !isStoryBeatAllowed(tree.metadata?.required_story_beat, storyBeat) ||
      !metadataConditionsPass(tree.metadata, playerCondition, relStateByTarget, characterId)
    ) {
      continue;
    }
    return { tree, relVersions };
  }
  return { tree: null, relVersions };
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

/**
 * Deduct time blocks INSIDE the caller's open transaction.
 *
 * The `client` is mandatory: spending TB on a separate pooled
 * connection would commit the deduction independently of the
 * surrounding choice transaction, so a later rollback could not
 * refund it (and, symmetrically, a rejected choice could keep
 * state the same transaction already wrote).
 */
export async function processTimeBlockCost(
  client: any,
  userId: string,
  amount: number
): Promise<{ success: boolean; error?: string; spent?: number }> {
  const result = await PlayerStateRepository.spendTimeBlocks(client, userId, amount);
  if (!result.success) {
    return { success: false, error: 'insufficient_blocks' };
  }
  return { success: true, spent: amount };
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

/**
 * Atomically claim a reward for a dialogue node. Returns true if this
 * is the first claim (grants should proceed), false if already claimed
 * (grants should be skipped).
 *
 * The full `claimKey` is passed by the caller so each effect path can
 * use a distinct, collision-free key (node-rewards, choice-rewards,
 * root-rewards) WITHOUT changing existing keys — preserving the
 * idempotency of already-claimed rewards for production users.
 */
export async function tryClaimReward(
  client: any,
  userId: string,
  claimKey: string,
  dialogueId: string,
  nodeId: string
): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO mission_reward_claims (user_id, claim_key, dialogue_id, node_id)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (claim_key) DO NOTHING
     RETURNING id`,
    [userId, claimKey, dialogueId, nodeId]
  );
  return result.rows.length > 0;
}

/**
 * Apply M15 reward grants (grant_credits / grant_item) idempotently.
 *
 * Centralized here so every effect path — selected-choice effects,
 * fallback-root effects, chunk-root effects, and destination-node
 * effects — flows rewards through ONE mechanism instead of each call
 * site duplicating the grant logic (which previously left choice-level
 * and root-level reward effects silently dropped, since `applyEffects`
 * only handles flag/state/stat/story_beat mutations).
 *
 * Each caller passes a unique `claimKeyPrefix` + `nodeId` so the claim
 * key never collides across paths:
 *   - destination-node rewards: `grant`     → `grant_<u>_<d>_<nextNodeId>`  (unchanged)
 *   - choice-level rewards:     `grant_choice` → `grant_choice_<u>_<d>_<choiceId>[_<currentNodeId>]`  (new)
 *   - root-level rewards:       `grant_root`  → `grant_root_<u>_<d>_<rootNodeId>`   (new)
 * The optional `claimScope` appends a suffix to disambiguate otherwise
 * identical keys — e.g. the same choice id reused on multiple nodes — so
 * their rewards stay independently claimable. The destination-node key is
 * byte-for-byte identical to the previous inline key, so already-claimed
 * node rewards stay idempotent.
 */
export async function grantDialogueRewards(
  client: any,
  userId: string,
  dialogueId: string,
  nodeId: string,
  effects: any,
  claimKeyPrefix: string = 'grant',
  claimScope?: string
): Promise<{ grantedCredits?: { amount: number; currency: string }; grantedItem?: { itemId: string } }> {
  let grantedCredits: { amount: number; currency: string } | undefined;
  let grantedItem: { itemId: string } | undefined;

  if (effects?.grant_credits || effects?.grant_item) {
    const scopeSuffix = claimScope ? `_${claimScope}` : '';
    const claimKey = `${claimKeyPrefix}_${userId}_${dialogueId}_${nodeId}${scopeSuffix}`;
    const isFirstClaim = await tryClaimReward(client, userId, claimKey, dialogueId, nodeId);
    if (isFirstClaim) {
      if (effects.grant_credits) {
        const creditsDelta = effects.grant_credits.currency === 'gold_credits' ? undefined : effects.grant_credits.amount;
        const goldDelta = effects.grant_credits.currency === 'gold_credits' ? effects.grant_credits.amount : undefined;
        await PlayerStateRepository.modifyBalance(client, userId, creditsDelta, goldDelta);
        grantedCredits = effects.grant_credits;
      }
      if (effects.grant_item) {
        // RETURNING distinguishes a real insert from an ON CONFLICT no-op:
        // the player may already own this item (granted via vault_unlock or
        // another node), in which case nothing was actually granted and the
        // response/telemetry must not claim otherwise.
        const vaultResult = await client.query(
          `INSERT INTO player_vault (user_id, item_id) VALUES ($1, $2) ON CONFLICT (user_id, item_id) DO NOTHING RETURNING item_id`,
          [userId, effects.grant_item]
        );
        if (vaultResult.rows.length > 0) {
          grantedItem = { itemId: effects.grant_item };
        }
      }
    }
  }

  return { grantedCredits, grantedItem };
}

export async function recordChoiceAndEffects(
  client: any,
  userId: string,
  dialogueId: string,
  nextNodeId: string,
  choiceIndex: number,
  chosenOptionId: string,
  fromNodeId: string,
  isEnd: boolean,
  nextNode: any
): Promise<{ grantedCredits?: { amount: number; currency: string }; grantedItem?: { itemId: string } }> {
  if (isEnd) {
    // Clear dialogue cursor + simulation flags so the player
    // returns to the live world after finishing an archive case.
    await PlayerStateRepository.clearDialogueAndSimulation(client, userId);
  } else {
    // Advance the dialogue cursor; preserve active_dialogue_id.
    const cursor = await PlayerStateRepository.getDialogueCursor(userId);
    await PlayerStateRepository.setDialogueCursor(
      client,
      userId,
      nextNodeId,
      cursor?.active_dialogue_id ?? dialogueId
    );
  }

  await client.query(
    `INSERT INTO player_dialogue_states (user_id, dialogue_tree_id, current_node_id, choices_made)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, dialogue_tree_id) DO UPDATE SET
       current_node_id = EXCLUDED.current_node_id,
       choices_made = player_dialogue_states.choices_made || EXCLUDED.choices_made`,
    [
      userId,
      dialogueId,
      nextNodeId,
      JSON.stringify([{ choiceIndex, choice_id: chosenOptionId, from_node: fromNodeId, to_node: nextNodeId }]),
    ]
  );

  // Apply EffectsSchema-validated effects to player_states.
  // Reuses the shared pipeline so NOW handling + clamping are
  // identical between the dialogue-choice path and IronGateValidator.
  const effects = nextNode.effects;
  await applyEffects(client, userId, effects);
  await applyRelationshipEffect(client, userId, nextNode.speaker_id, effects?.relationship_effect, true);
  // M15: grant destination-node rewards idempotently via the shared
  // helper (claim key `grant_<u>_<d>_<nextNodeId>` is unchanged).
  return grantDialogueRewards(client, userId, dialogueId, nextNodeId, effects, 'grant');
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

export async function getDialogState(userId: string, dialogueId: string) {
  const dialogueResult = await queryOLTP(
    'SELECT id, name, description, start_node_id, metadata FROM dialogue_trees WHERE id = $1',
    [dialogueId]
  );

  if (dialogueResult.rows.length === 0) {
    return { error: 'not_found' as const };
  }

  const cursor = await PlayerStateRepository.getDialogueCursor(userId);

  if (!cursor) {
    return { error: 'player_not_found' as const };
  }

  const {
    current_node_id,
    time_blocks: _time_blocks,
    is_in_simulation,
    simulation_mystery_id,
  } = cursor;

  // Branch to the archive resolver when the player is in
  // simulation mode. The archive resolver force-merges ALL overlays
  // for the mystery regardless of ARCHIVED status, so legacy play
  // gets the full investigation tree.
  let resolved;
  if (is_in_simulation && simulation_mystery_id) {
    const isNsfwUnlocked = await DialogueResolver.getUserNsfwStatus(userId);
    resolved = await DialogueResolver.resolveTreeForArchive(
      dialogueId,
      simulation_mystery_id,
      isNsfwUnlocked
    );
  } else {
    // Live resolver: merges overlays for ACTIVE mysteries the user
    // is investigating or that are globally active.
    resolved = await DialogueResolver.resolveTreeForUser(userId, dialogueId);
  }

  const currentNodeId = current_node_id || resolved.rootId;
  const currentNode = resolved.nodes[currentNodeId];

  if (!currentNode) {
    return { error: 'invalid_node' as const };
  }

  // Compose a dialogue object with tree metadata + resolved
  // nodes so callers (e.g. buildDialogueResponse) get the
  // overlaid view, not the raw base.
  const dialogue = {
    ...dialogueResult.rows[0],
    start_node_id: resolved.rootId,
    nodes: resolved.nodes,
  };

  return { dialogue, currentNodeId, currentNode, nodes: resolved.nodes };
}

/**
 * Insert a player into a mystery (the "Trigger Choice" action).
 * Idempotent: ON CONFLICT DO NOTHING means picking the same
 * choice twice is a no-op.
 */
export async function joinMystery(
  client: any,
  userId: string,
  mysteryId: string
): Promise<void> {
  await client.query(
    `INSERT INTO player_mysteries (user_id, mystery_id, status)
     VALUES ($1, $2, 'INVESTIGATING')
     ON CONFLICT (user_id, mystery_id) DO NOTHING`,
    [userId, mysteryId]
  );
}

async function processVaultUnlock(
  client: any,
  userId: string,
  vaultUnlockId: string
): Promise<{ id: string; title: string } | null> {
  const itemResult = await client.query(
    'SELECT id, title FROM vault_items WHERE id = $1',
    [vaultUnlockId]
  );
  if (itemResult.rows.length === 0) {
    return null;
  }
  await client.query(
    `INSERT INTO player_vault (user_id, item_id)
     VALUES ($1, $2)
     ON CONFLICT (user_id, item_id) DO NOTHING`,
    [userId, vaultUnlockId]
  );
  return itemResult.rows[0];
}

async function processAlignmentChange(
  client: any,
  userId: string,
  alignment: 'loyalist' | 'fugitive'
): Promise<void> {
  await PlayerStateRepository.setAlignment(client, userId, alignment);
}

async function processRelationshipAndCheckEnd(
  nextNode: any
): Promise<{ isEnd: boolean }> {
  const isEnd = nextNode.is_end === true || (!nextNode.choices || nextNode.choices.length === 0);
  return { isEnd };
}

// ============================================================
// ChoiceFailureError
//
// Thrown when a choice is rejected mid-processing (bad next node,
// stale vault reference, insufficient time blocks). `processChoice`
// mutates player state as it goes — the vault insert, the TB
// deduction, choice/node effects — so returning `{ success: false }`
// from inside `withOLTPTransaction` would COMMIT everything applied
// before the rejection (e.g. handing over a vault item on a choice
// the player could not afford). Throwing makes the transaction roll
// back; `processChoiceInTransaction` catches it and maps it back to
// a `{ success: false, error }` result for the route handlers.
//
// Mirrors GuardFailureError in IronGateValidator (chunk-boundary path).
// ============================================================
export class ChoiceFailureError extends Error {
  constructor(public errorCode: ChoiceFailureCode) {
    super(`Choice rejected: ${errorCode}`);
    this.name = 'ChoiceFailureError';
  }
}

export type ChoiceFailureCode =
  | 'invalid_next_node'
  | 'invalid_vault_item'
  | 'insufficient_time_blocks';

export interface ProcessChoiceResult {
  success: boolean;
  timeBlocksSpent?: number;
  error?: string;
  unlockedVaultItem?: { id: string; title: string };
  breakthrough?: BreakthroughResult;
  mysterySolveStatus?: {
    mysteryId: string;
    isBreakthrough: boolean;
    kind: 'winner' | 'solver' | 'late';
  };
  alignmentChange?: 'loyalist' | 'fugitive';
  grantedCredits?: { amount: number; currency: string };
  grantedItem?: { itemId: string };
}

/**
 * Run `processChoice` in a single OLTP transaction with all-or-nothing
 * semantics: every mutation it performs (vault unlock, TB deduction,
 * choice + node effects, reward claims, cursor advance) either commits
 * together or is rolled back together.
 *
 * Route handlers must use this instead of wrapping `processChoice` in
 * their own `withOLTPTransaction`, because a plain callback return
 * commits — which is exactly how a rejected choice used to keep its
 * already-applied side effects.
 */
export async function processChoiceInTransaction(
  userId: string,
  dialogueId: string,
  choiceIndex: number,
  chosenOption: DialogueChoice,
  currentNodeId: string,
  nodes: any
): Promise<ProcessChoiceResult> {
  try {
    return await withOLTPTransaction((client) =>
      processChoice(client, userId, dialogueId, choiceIndex, chosenOption, currentNodeId, nodes)
    );
  } catch (err) {
    if (err instanceof ChoiceFailureError) {
      return { success: false, error: err.errorCode };
    }
    throw err;
  }
}

export async function processChoice(
  client: any,
  userId: string,
  dialogueId: string,
  choiceIndex: number,
  chosenOption: DialogueChoice,
  currentNodeId: string,
  nodes: any
): Promise<ProcessChoiceResult> {
  let timeBlocksSpent = 0;

  const nextNodeId = chosenOption.next_node_id;
  const nextNode = nodes[nextNodeId];

  if (!nextNode) {
    throw new ChoiceFailureError('invalid_next_node');
  }

  // Validate + unlock the vault BEFORE charging time blocks or mutating
  // relationship state. A stale or missing vault reference must fail fast
  // so retrying the rejected choice cannot repeatedly consume time blocks
  // or accumulate relationship deltas.
  //
  // The insert is safe to run first ONLY because every rejection below
  // throws: a failed TB guard rolls this transaction back, so the player
  // never keeps a gated item they did not pay for.
  let unlockedVaultItem: { id: string; title: string } | undefined;
  if (chosenOption.vault_unlock) {
    const result = await processVaultUnlock(client, userId, chosenOption.vault_unlock);
    if (!result) {
      throw new ChoiceFailureError('invalid_vault_item');
    }
    unlockedVaultItem = result;
  }

  if (chosenOption.time_block_cost && chosenOption.time_block_cost.amount > 0) {
    // Deducted on the SAME client/transaction as the vault insert above,
    // so the two can never diverge (item granted but TB never charged, or
    // TB charged but the choice rolled back).
    const tbResult = await processTimeBlockCost(client, userId, chosenOption.time_block_cost.amount);
    if (!tbResult.success) {
      throw new ChoiceFailureError('insufficient_time_blocks');
    }
    timeBlocksSpent = tbResult.spent ?? 0;
  }

  const relationshipSpeakerId = nextNode.speaker_id;
  if (chosenOption.relationship_change && relationshipSpeakerId) {
    await processRelationshipChange(
      client,
      userId,
      relationshipSpeakerId,
      chosenOption.relationship_change.stat,
      chosenOption.relationship_change.amount
    );
  }
  await applyRelationshipEffect(
    client,
    userId,
    relationshipSpeakerId,
    chosenOption.effects?.relationship_effect,
    !chosenOption.relationship_change
  );

  const { isEnd } = await processRelationshipAndCheckEnd(nextNode);

  // Apply the choice's own effects (choice-level stat_set/flag_set/state_set)
  // BEFORE the destination node's effects. Both go through the shared
  // applyEffects pipeline so NOW handling + clamping are identical.
  // stat_set deltas accumulate from both; flag_set/state_set follow
  // overwrite semantics (node effects applied last take precedence).
  // Choice-level grant_credits / grant_item also flow through the shared
  // idempotent reward helper (distinct `grant_choice` claim key) so they
  // are no longer silently dropped when a choice carries reward effects.
  let choiceRewards: { grantedCredits?: { amount: number; currency: string }; grantedItem?: { itemId: string } } = {};
  if (chosenOption.effects) {
    await applyEffects(client, userId, chosenOption.effects);
    choiceRewards = await grantDialogueRewards(
      client,
      userId,
      dialogueId,
      chosenOption.id,
      chosenOption.effects,
      'grant_choice',
      currentNodeId
    );
  }

  const { grantedCredits: nodeCredits, grantedItem: nodeItem } = await recordChoiceAndEffects(
    client,
    userId,
    dialogueId,
    nextNodeId,
    choiceIndex,
    chosenOption.id,
    currentNodeId,
    isEnd,
    nextNode
  );

  const { result: breakthrough, status: mysterySolveStatus } =
    await processBreakthroughSolve(client, userId, chosenOption.mystery_solve);

  let alignmentChange: 'loyalist' | 'fugitive' | undefined;
  if (chosenOption.alignment_change) {
    await processAlignmentChange(client, userId, chosenOption.alignment_change);
    alignmentChange = chosenOption.alignment_change;
  }

  // Surface whichever rewards were granted (choice-level rewards take
  // precedence if the choice carried them; otherwise the destination
  // node's rewards). In practice content authors attach grants to one
  // of the two, not both.
  return {
    success: true,
    timeBlocksSpent,
    unlockedVaultItem,
    mysterySolveStatus,
    breakthrough,
    alignmentChange,
    grantedCredits: choiceRewards.grantedCredits ?? nodeCredits,
    grantedItem: choiceRewards.grantedItem ?? nodeItem,
  };
}
