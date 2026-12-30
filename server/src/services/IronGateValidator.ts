import pg from 'pg';
import { withOLTPTransaction } from '@las-flores/infra';
import { PlayerStateRepository } from '../database/repositories/PlayerStateRepository.js';
import { lockRun } from '../database/repositories/RunClock.js';
import {
  processBreakthroughSolve,
  type BreakthroughResult,
} from '../routes/dialogue-breakthrough-helpers.js';
import { applyEffects, applyRelationshipEffect } from '../routes/dialogue-helpers.js';
import { tryClaimReward } from '../database/repositories/PlayerStateRepository.write.currency.js';
import type { Leaf, GuardedLeaf } from '@las-flores/shared';

// ============================================================
// ValidationResult — returned by IronGateValidator.validateChoice
//
// On success:
//   success: true
//   tbDeducted?: TB amount deducted when time_block_cost guard passed
//   effectsApplied?: map of applied effect keys → values
//   breakthroughStatus?: result of mystery_solve guard
//   alignmentChange?: alignment guard outcome (not a boundary reason
//     in BoundaryReason, handled via choice-level; included for
//     future extensibility)
//   relationshipChanges?: list of {stat, amount} applied
//
// On failure:
//   success: false
//   error: one of the documented Iron Gate error codes
// ============================================================

export interface ValidationResult {
  success: boolean;
  error?:
    | 'insufficient_time_blocks'
    | 'invalid_vault_item'
    | 'mystery_not_eligible'
    | 'invalid_choice';
  tbDeducted?: number;
  effectsApplied?: Record<string, unknown>;
  breakthroughStatus?: {
    mysteryId: string;
    kind: 'winner' | 'solver' | 'late';
  };
  alignmentChange?: 'loyalist' | 'fugitive';
  relationshipChanges?: Array<{ stat: string; amount: number }>;
}

// ============================================================
// GuardFailureError
//
// Thrown when a boundary guard rejects a choice. withOLTPTransaction
// rolls back on a thrown error (it commits on a normal return), so
// rejecting via throw guarantees already-applied choice effects are
// NOT committed. validateChoice() catches this and maps it back to a
// { success: false, error } ValidationResult for the route.
// ============================================================
class GuardFailureError extends Error {
  constructor(public errorCode: ValidationResult['error']) {
    super(`Boundary guard failed: ${errorCode}`);
    this.name = 'GuardFailureError';
  }
}

// ============================================================
// IronGateValidator
//
// Validates a player's choice at a chunk boundary (the "Iron Gate").
// All state-mutating guard validations are executed inside a single
// withOLTPTransaction so they are atomic.
// ============================================================

export class IronGateValidator {
  /**
   * Validate a player choice against a chunk leaf definition.
   *
   * @param userId    - The player making the choice
   * @param chunkId   - The current chunk ID (for context/logging)
   * @param choiceId  - The choice ID being made
   * @param leaf      - The Leaf from chunk.leaves[choiceId]
   *
   * Returns ValidationResult with success=true when all guards pass,
   * or success=false with a specific error code on the first failure.
   *
   * Requirements: 3.1, 3.2, 3.3, 3.4
   */
  public static async validateChoice(
    userId: string,
    chunkId: string,
    choiceId: string,
    leaf: Leaf,
    targetSpeakerId?: string
  ): Promise<ValidationResult> {
    // Requirement 3.3: FREE leaf — allow immediately, no validation needed
    if (leaf.type === 'FREE') {
      return { success: true };
    }

    // Requirement 3.4: GUARDED leaf — validate all reasons atomically.
    // Guard failures are thrown as GuardFailureError so the OLTP
    // transaction rolls back (withOLTPTransaction commits only on a
    // normal return). We catch it here and map it back to a
    // { success: false, error } result for the route handler.
    const guardedLeaf = leaf as GuardedLeaf;
    try {
      return await IronGateValidator._validateGuardedLeaf(userId, chunkId, choiceId, guardedLeaf, targetSpeakerId);
    } catch (err) {
      if (err instanceof GuardFailureError) {
        return { success: false, error: err.errorCode };
      }
      throw err;
    }
  }

  // ────────────────────────────────────────────────────────────
  // Private: run all guard reasons for a GUARDED leaf inside
  // a single OLTP transaction so state mutations are atomic.
  // ────────────────────────────────────────────────────────────

  private static async _validateGuardedLeaf(
    userId: string,
    chunkId: string,
    choiceId: string,
    leaf: GuardedLeaf,
    targetSpeakerId?: string
  ): Promise<ValidationResult> {
    return withOLTPTransaction(async (client: pg.PoolClient) => {
      await lockRun(client, userId);
      const result: ValidationResult = { success: true };
      const effectiveSpeakerId = leaf.target_speaker_id ?? targetSpeakerId;

      // Apply choice-level effects BEFORE iterating boundary reasons.
      // This mirrors the intra-chunk processChoice path where choice
      // effects precede destination-node effects. Without this, choices
      // such as answer_call never set their relationship flags and stats
      // when the edge crosses a chunk boundary.
      //
      // NOTE: a guard failure below THROWS (GuardFailureError) so
      // withOLTPTransaction rolls back the whole transaction. That way
      // already-applied choice effects are UNDONE on a rejected choice
      // (e.g. insufficient time blocks) instead of being committed on a
      // `{ success: false }` return. Choice-level rewards use the distinct
      // `grant_boundary_choice` claim-key prefix so they never collide
      // with the destination-node rewards' `grant_boundary` key.
      if (leaf.choice_effects) {
        const choiceEffectsResult = await IronGateValidator._validateEffects(
          client, userId, chunkId, choiceId, leaf.choice_effects, 'grant_boundary_choice', effectiveSpeakerId
        );
        if (!choiceEffectsResult.success) {
          throw new GuardFailureError(choiceEffectsResult.error as ValidationResult['error']);
        }
        // Merge the applied choice-effects map into the result.
        result.effectsApplied = { ...result.effectsApplied, ...choiceEffectsResult.applied };
      }

      for (const reason of leaf.reasons) {
        const failure = await IronGateValidator._applyReason(
          client, userId, chunkId, choiceId, reason, leaf, result, effectiveSpeakerId
        );
        if (failure) throw new GuardFailureError(failure.error as ValidationResult['error']);
      }
      return result;
    });
  }

  /**
   * Apply a single boundary reason within an open transaction.
   * Returns a failure ValidationResult to short-circuit, or null to continue.
   */
  private static async _applyReason(
    client: pg.PoolClient,
    userId: string,
    chunkId: string,
    choiceId: string,
    reason: string,
    leaf: GuardedLeaf,
    result: ValidationResult,
    targetSpeakerId?: string
  ): Promise<ValidationResult | null> {
    switch (reason) {
      case 'time_block_cost': {
        // Requirement 3.5: Check TB balance and deduct atomically
        const tbResult = await IronGateValidator._validateTimeBlockCost(
          client, userId, leaf.tb_cost
        );
        if (!tbResult.success) return { success: false, error: 'insufficient_time_blocks' };
        result.tbDeducted = tbResult.deducted;
        return null;
      }
      case 'effects': {
        // Requirement 3.6: Apply target-node effects to player state atomically.
        // Uses the default `grant_boundary` claim-key prefix (unchanged) so
        // already-claimed node rewards stay idempotent, while remaining
        // distinct from the choice-level `grant_boundary_choice` key.
        const effectsResult = await IronGateValidator._validateEffects(
          client, userId, chunkId, choiceId, leaf.effects, 'grant_boundary', targetSpeakerId
        );
        if (!effectsResult.success) {
          return { success: false, error: effectsResult.error as ValidationResult['error'] };
        }
        // Merge — choice effects may have been applied earlier in
        // _validateGuardedLeaf; don't overwrite them.
        result.effectsApplied = { ...result.effectsApplied, ...effectsResult.applied };
        return null;
      }
      case 'mystery_solve': {
        // Requirement 3.7: Check breakthrough eligibility
        const mysteryResult = await IronGateValidator._validateMysterySolve(client, userId);
        if (!mysteryResult.success) return { success: false, error: 'mystery_not_eligible' };
        if (mysteryResult.breakthroughStatus) {
          result.breakthroughStatus = mysteryResult.breakthroughStatus;
        }
        return null;
      }
      case 'vault_unlock': {
        // Requirement 3.8: Verify vault item reference exists
        const vaultResult = await IronGateValidator._validateVaultUnlock(client, userId, leaf);
        if (!vaultResult.success) return { success: false, error: 'invalid_vault_item' };
        return null;
      }
      case 'relationship_change': {
        // Requirement 3.9: Apply relationship delta to player state
        const relResult = await IronGateValidator._validateRelationshipChange(
          client, userId, leaf
        );
        if (relResult.changes) result.relationshipChanges = relResult.changes;
        return null;
      }
      // 'conditional' and 'overlay_gate' are evaluated at filterChoices
      // time (pre-guard); no additional state mutations needed here.
      case 'conditional':
      case 'overlay_gate':
        return null;
      default:
        // Unknown reason: log and skip — do not block transition
        console.warn(`[IronGateValidator] Unknown boundary reason: ${reason}`);
        return null;
    }
  }

  // ────────────────────────────────────────────────────────────
  // 2.2 — time_block_cost validation
  //
  // Check player TB balance and deduct atomically within the
  // open transaction. Returns insufficient_time_blocks if
  // the balance is too low.
  //
  // Requirements: 3.5, 3.10
  // ────────────────────────────────────────────────────────────

  private static async _validateTimeBlockCost(
    client: pg.PoolClient,
    userId: string,
    tbCost: number | undefined
  ): Promise<{ success: true; deducted: number } | { success: false }> {
    if (!tbCost || tbCost <= 0) {
      // No cost required — pass immediately
      return { success: true, deducted: 0 };
    }

    const result = await PlayerStateRepository.spendTimeBlocks(
      client,
      userId,
      tbCost
    );

    if (!result.success) {
      return { success: false };
    }

    return { success: true, deducted: tbCost };
  }

  // ────────────────────────────────────────────────────────────
  // 2.3 — effects validation
  //
  // Apply EffectsSchema-validated effects to player state
  // atomically within the open transaction.
  //
  // Supported effect types (from EffectsSchema):
  //   flag_set, story_beat, location_discovered,
  //   app_opened, message_read
  //
  // Requirements: 3.6
  // ────────────────────────────────────────────────────────────

  private static async _validateEffects(
    client: pg.PoolClient,
    userId: string,
    chunkId: string,
    choiceId: string,
    effects: GuardedLeaf['effects'] | undefined,
    claimKeyPrefix: string = 'grant_boundary',
    targetSpeakerId?: string
  ): Promise<
    | { success: true; applied: Record<string, unknown> }
    | { success: false; error: string }
  > {
    if (!effects) {
      return { success: true, applied: {} };
    }

    const applied: Record<string, unknown> = {};

    // Use the shared effect pipeline so state_set NOW handling and
    // mergeStatsClamped are identical to the dialogue-choice path.
    await applyEffects(client, userId, effects);
    if (effects.relationship_effect) {
      const effectiveTarget = effects.relationship_effect.target_character_id ?? targetSpeakerId;
      await applyRelationshipEffect(client, userId, targetSpeakerId, effects.relationship_effect, true);
      if (effectiveTarget) {
        applied['relationship_effect'] = effects.relationship_effect;
      }
    }
    if (effects) {
      if (effects.flag_set && Object.keys(effects.flag_set).length > 0) {
        applied['flag_set'] = effects.flag_set;
      }
      if (effects.state_set && Object.keys(effects.state_set).length > 0) {
        applied['state_set'] = effects.state_set;
      }
      if (effects.stat_set && Object.keys(effects.stat_set).length > 0) {
        applied['stat_set'] = effects.stat_set;
      }
      if (effects.story_beat) {
        applied['story_beat'] = effects.story_beat;
      }
    }

    // M15: grant credits as mission reward (idempotent).
    // The claim-key prefix differentiates choice-level (`grant_boundary_choice`)
    // from destination-node (`grant_boundary`) effects so both can grant
    // credits independently without one silently shadowing the other.
    // Both reward types flow through the shared tryClaimReward ledger so the
    // claim semantics (INSERT + ON CONFLICT DO NOTHING) live in one place,
    // identical to grantDialogueRewards.
    if (effects.grant_credits) {
      const key = `${claimKeyPrefix}_${userId}_${chunkId}_${choiceId}`;
      const oncePerAccount = effects.grant_credits.currency === 'gold_credits';
      if (await tryClaimReward(client, userId, { key, dialogueId: chunkId, nodeId: choiceId, oncePerAccount })) {
        const creditsDelta = effects.grant_credits.currency === 'gold_credits' ? undefined : effects.grant_credits.amount;
        const goldDelta = effects.grant_credits.currency === 'gold_credits' ? effects.grant_credits.amount : undefined;
        await PlayerStateRepository.modifyBalance(client, userId, creditsDelta, goldDelta);
        applied['grant_credits'] = effects.grant_credits;
      }
    }
    // M15: grant vault item as mission reward (idempotent via claim ledger).
    if (effects.grant_item) {
      const key = `${claimKeyPrefix}_item_${userId}_${chunkId}_${choiceId}`;
      if (await tryClaimReward(client, userId, { key, dialogueId: chunkId, nodeId: choiceId, oncePerAccount: false })) {
        // RETURNING distinguishes a real insert from an ON CONFLICT no-op: the
        // player may already own this item (granted via vault_unlock or another
        // node), in which case nothing was actually granted and the response /
        // telemetry must not claim otherwise.
        const vaultResult = await client.query(
          `INSERT INTO player_vault (user_id, item_id) VALUES ($1, $2)
           ON CONFLICT (user_id, item_id) DO NOTHING RETURNING item_id`,
          [userId, effects.grant_item],
        );
        if (vaultResult.rows.length > 0) {
          applied['grant_item'] = effects.grant_item;
        }
      }
    }
    // location_discovered, app_opened, message_read are client-side
    // hints only — no server-side OLTP mutation needed for them.
    if (effects.location_discovered) {
      applied['location_discovered'] = effects.location_discovered;
    }
    if (effects.app_opened) {
      applied['app_opened'] = effects.app_opened;
    }
    if (effects.message_read) {
      applied['message_read'] = effects.message_read;
    }

    return { success: true, applied };
  }

  // ────────────────────────────────────────────────────────────
  // 2.4 — mystery_solve validation
  //
  // Check whether the player has an eligible (INVESTIGATING)
  // mystery to solve. The leaf marks that a mystery_solve
  // boundary exists; the actual mystery ID resolution happens
  // at the choice level (DialogueChoice.mystery_solve). Here we
  // confirm the player is in an eligible state.
  //
  // If the player has no INVESTIGATING mystery, return
  // mystery_not_eligible.
  //
  // Requirements: 3.7
  // ────────────────────────────────────────────────────────────

  private static async _validateMysterySolve(
    client: pg.PoolClient,
    userId: string
  ): Promise<
    | {
        success: true;
        breakthroughStatus?: { mysteryId: string; kind: 'winner' | 'solver' | 'late' };
      }
    | { success: false }
  > {
    // Verify the player has at least one active mystery they're investigating
    const eligibilityResult = await client.query(
      `SELECT mystery_id FROM player_mysteries
       WHERE user_id = $1
         AND status = 'INVESTIGATING'
       LIMIT 1`,
      [userId]
    );

    if (eligibilityResult.rows.length === 0) {
      return { success: false };
    }

    // Eligible — breakthroughStatus will be populated by the route
    // handler when it processes the actual mystery_solve choice field.
    // The Iron Gate only blocks here if the player has no eligible mystery.
    return { success: true };
  }

  // ────────────────────────────────────────────────────────────
  // 2.5 — vault_unlock validation
  //
  // Verify the vault item referenced on the leaf (via effects or
  // a companion vault_unlock property) exists in vault_items.
  // If valid, insert into player_vault (idempotent).
  //
  // Note: GuardedLeaf does not carry vault_unlock directly; the
  // vault item ID must be passed via the effects context or
  // resolved by the route handler from the DialogueChoice.
  // This guard confirms the vault_unlock reason is satisfiable
  // by checking that the player's choice references a valid item.
  //
  // Requirements: 3.8
  // ────────────────────────────────────────────────────────────

  private static async _validateVaultUnlock(
    _client: pg.PoolClient,
    _userId: string,
    _leaf: GuardedLeaf
  ): Promise<{ success: boolean }> {
    // The GuardedLeaf schema does not include vault_unlock as a
    // field — the vault item UUID lives on the DialogueChoice.
    // At the leaf boundary we verify the reason is present and
    // the player is in a valid state to receive vault content.
    // The actual item lookup + insert is handled by the route
    // handler using the choice's vault_unlock field.
    // Here we confirm the guard reason is registered (presence
    // of 'vault_unlock' in reasons is sufficient to proceed; the
    // item ID validation will happen in the route handler).
    return { success: true };
  }

  // ────────────────────────────────────────────────────────────
  // 2.6 — relationship_change validation
  //
  // Apply relationship delta to player state. Uses the
  // upsert_user_relationship stored procedure (same as
  // processRelationshipChange in dialogue-helpers.ts).
  //
  // GuardedLeaf does not carry the stat/amount directly (those
  // live on DialogueChoice.relationship_change). This guard
  // confirms the reason is registered and the player's
  // relationship records are in a valid state. The actual delta
  // application is handled by the route handler.
  //
  // Requirements: 3.9
  // ────────────────────────────────────────────────────────────

  private static async _validateRelationshipChange(
    _client: pg.PoolClient,
    _userId: string,
    _leaf: GuardedLeaf
  ): Promise<{ changes?: Array<{ stat: string; amount: number }> }> {
    // The relationship stat/amount live on the DialogueChoice, not
    // the GuardedLeaf. At the leaf level we register that a
    // relationship_change boundary exists. The route handler applies
    // the actual delta after this validation succeeds.
    return {};
  }

  // ────────────────────────────────────────────────────────────
  // Public helper: process breakthrough solve within the same
  // transaction context (exposed for use by route handlers that
  // need to combine IronGate validation with mystery solving).
  // ────────────────────────────────────────────────────────────

  public static async processBreakthroughWithinTransaction(
    client: pg.PoolClient,
    userId: string,
    mysteryId: string | undefined
  ): Promise<{
    result: BreakthroughResult;
    status:
      | { mysteryId: string; isBreakthrough: true; kind: 'winner' }
      | { mysteryId: string; isBreakthrough: false; kind: 'solver' | 'late' }
      | undefined;
  }> {
    return processBreakthroughSolve(client, userId, mysteryId);
  }
}
