// api/runtime/src/resolve/dialogue.ts
// SC-505 (choice reachability validation, R11) & SC-506 (transactional effect application).
// DB-free: persistence is injected through ports.

import {
  EMPTY_GATE_CONTEXT,
  evaluate,
  isOpen,
  type ContentTier,
  type DialogueChoiceDef,
  type DialogueDef,
  type DialogueEffects,
  type DialogueGateContext,
  type DialogueNodeDef,
} from '@las-flores/api-contracts';
import type { RelationshipStore, WorldPorts } from '../effects/ports.js';
import { applyRelationshipDeltas, relationshipSnapshot, type RelationshipDeltaResult } from '../effects/relationship-delta.js';
import { endIfLastDayIsOver } from '../effects/run-clock.js';
import { remainingBlocks, spendTime } from '../effects/tick.js';
import type { DialogueProgress, DialogueProgressRepository, GameFlagRepository, GameRepository, GameVars } from '../state/ports.js';
import { runEndingFor, type RunEnding } from '../state/run-endings.js';

export type DialogueChoiceErrorCode =
  | 'dialogue_unavailable'
  | 'node_not_found'
  | 'node_condition_unmet'
  | 'choice_not_on_node'
  | 'choice_condition_unmet'
  | 'target_node_not_found'
  | 'target_condition_unmet'
  | 'cursor_mismatch'
  | 'insufficient_time_blocks'
  | 'vault_item_missing'
  | 'world_ports_required';

export class DialogueChoiceError extends Error {
  constructor(
    readonly code: DialogueChoiceErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = 'DialogueChoiceError';
  }
}

/** What dialogue gates read besides flags. Without a relationship store, relationship gates never match. */
export async function loadGateContext(
  ports: { progress: Pick<DialogueProgressRepository, 'getGameVars'>; relationships?: Pick<RelationshipStore, 'listForGame'> },
  playerId: string,
  gameId: string,
): Promise<DialogueGateContext & GameVars> {
  const vars = await ports.progress.getGameVars(playerId, gameId);
  const rows = (await ports.relationships?.listForGame(gameId)) ?? [];
  return { ...vars, relationships: new Map(rows.map((r) => [r.characterId, relationshipSnapshot(r)])) };
}

/** Returns all choices on `nodeId` that are open under `trueFlags` and `ctx`. */
export function getAvailableChoices(
  dialogue: DialogueDef,
  nodeId: string,
  trueFlags: ReadonlySet<string>,
  ctx: DialogueGateContext = EMPTY_GATE_CONTEXT,
): DialogueChoiceDef[] {
  const node = dialogue.nodes[nodeId];
  if (!node) {
    throw new DialogueChoiceError('node_not_found', `node '${nodeId}' does not exist in dialogue '${dialogue.slug}'`);
  }
  return (node.choices ?? []).filter((c) => isOpen(c, trueFlags, ctx));
}

/** BFS reachability check from `fromNodeId` to `targetNodeId` following only condition-satisfied choices. */
export function isNodeReachable(
  dialogue: DialogueDef,
  fromNodeId: string,
  targetNodeId: string,
  trueFlags: ReadonlySet<string>,
  ctx: DialogueGateContext = EMPTY_GATE_CONTEXT,
): boolean {
  if (!dialogue.nodes[fromNodeId] || !dialogue.nodes[targetNodeId]) return false;
  const visited = new Set<string>();
  const queue: string[] = [fromNodeId];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = dialogue.nodes[id];
    if (!node) continue;
    if (node.condition !== undefined && !evaluate(node.condition, trueFlags)) continue;
    if (id === targetNodeId) return true;
    for (const c of node.choices ?? []) {
      if (isOpen(c, trueFlags, ctx)) {
        if (!visited.has(c.next_node_id)) queue.push(c.next_node_id);
      }
    }
  }
  return false;
}

/**
 * Validates that `choiceId` is present on `currentNodeId`, its conditions hold under `trueFlags`,
 * and its target node exists (R11: validate before applying effects).
 */
export function validateDialogueChoice(
  dialogue: DialogueDef,
  currentNodeId: string,
  choiceId: string,
  trueFlags: ReadonlySet<string>,
  ctx: DialogueGateContext = EMPTY_GATE_CONTEXT,
): { choice: DialogueChoiceDef; nextNode: DialogueNodeDef } {
  const current = dialogue.nodes[currentNodeId];
  if (!current) {
    throw new DialogueChoiceError('node_not_found', `node '${currentNodeId}' does not exist in dialogue '${dialogue.slug}'`);
  }
  if (current.condition !== undefined && !evaluate(current.condition, trueFlags)) {
    throw new DialogueChoiceError('node_condition_unmet', `condition on node '${currentNodeId}' is not met`);
  }
  const choice = (current.choices ?? []).find((c) => c.id === choiceId);
  if (!choice) {
    throw new DialogueChoiceError('choice_not_on_node', `choice '${choiceId}' is not on node '${currentNodeId}'`);
  }
  if (!isOpen(choice, trueFlags, ctx)) {
    throw new DialogueChoiceError('choice_condition_unmet', `condition on choice '${choiceId}' is not met`);
  }
  const nextNode = dialogue.nodes[choice.next_node_id];
  if (!nextNode) {
    throw new DialogueChoiceError(
      'target_node_not_found',
      `target node '${choice.next_node_id}' does not exist in dialogue '${dialogue.slug}'`,
    );
  }
  return { choice, nextNode };
}

/** Rewards kept outside the run's flags and progress. Vault items and gold credits belong to the account, credits to the run. */
export interface PlayerRewards {
  /** Undefined when the item does not exist. Unlocking twice is a no-op, reported as `isNew: false`. */
  unlockVaultItem(playerId: string, itemId: string): Promise<{ id: string; title: string; isNew: boolean } | undefined>;
  /** Pays each claimKey at most once: credits once per run, gold once per account. False when already paid. */
  grantCredits(playerId: string, claimKey: string, grant: NonNullable<DialogueEffects['grant_credits']>): Promise<boolean>;
  setAlignment(playerId: string, alignment: NonNullable<DialogueEffects['alignment_change']>): Promise<void>;
}

/** One choice can pay several times: the opening node, the choice and the destination node each carry effects. */
export interface DialogueRewardResult {
  /** Only items the player did not own yet. */
  unlockedVaultItems?: Array<{ id: string; title: string }>;
  alignmentChange?: NonNullable<DialogueEffects['alignment_change']>;
  grantedCredits?: Array<NonNullable<DialogueEffects['grant_credits']>>;
}

export interface DialogueEffectPorts {
  runs: Pick<GameRepository, 'assertPlayable' | 'recordEnding' | 'endByTimeLimit' | 'runExclusive'>;
  flags: Pick<GameFlagRepository, 'getTrueFlags' | 'setFlag'>;
  progress: DialogueProgressRepository;
  world?: WorldPorts;
  rewards?: PlayerRewards;
}

export interface ApplyDialogueChoiceInput {
  dialogue: DialogueDef;
  playerId: string;
  gameId: string;
  revisionId: string;
  choiceId: string;
  /** Start a finished dialogue over. Explicit, so a double-submitted last choice is still a cursor mismatch. */
  restart?: boolean;
  /** Optional explicit node; defaults to persisted progress or `dialogue.start_node_id`. */
  currentNodeId?: string;
  /** Drops relationship effects on characters that are not `named`; without it every authored target is trusted. */
  tierOf?: (characterSlug: string) => ContentTier | undefined;
  /** The run is over once this day has no time left. Undefined: no limit. */
  lastDay?: number;
}

export interface ApplyDialogueChoiceResult extends DialogueRewardResult {
  previousNodeId: string;
  choice: DialogueChoiceDef;
  nextNode: DialogueNodeDef;
  availableChoices: DialogueChoiceDef[];
  appliedFlags: string[];
  stateSet: Record<string, string>;
  statSet: Record<string, number>;
  storyBeat?: string;
  /** What is left of today. Set when the choice took time. */
  timeBlocksRemaining?: number;
  relationshipDelta?: RelationshipDeltaResult;
  /** This choice reached the run's ending: no further gameplay, the run now waits to be completed. */
  runEnding?: RunEnding;
  /** This choice used up the run's last day: the run is completed. */
  runEnded?: true;
}

interface EffectSource { claim: string; effects: DialogueEffects | undefined }

/** JSON, not a joined string: node and choice ids may contain any separator. */
const claimKey = (...parts: string[]): string => JSON.stringify(parts);

function collectEffects(list: EffectSource[]) {
  const flagsToSet = new Set<string>();
  const stateSet: Record<string, string> = {};
  const statSet: Record<string, number> = {};
  let storyBeat: string | undefined;
  // Null prototype: slugs are content-controlled, so `__proto__` must be an ordinary key.
  const relDelta: NonNullable<DialogueEffects['relationship_delta']> = Object.create(null);
  const relSet: NonNullable<DialogueEffects['relationship_set']> = Object.create(null);
  const rewards: EffectSource[] = [];

  for (const source of list) {
    const eff = source.effects;
    if (!eff) continue;
    for (const [slug, axes] of Object.entries(eff.relationship_delta ?? {})) {
      const acc: Record<string, number> = (relDelta[slug] ??= Object.create(null));
      for (const [axis, v] of Object.entries(axes)) acc[axis] = (acc[axis] ?? 0) + (v ?? 0);
    }
    for (const [slug, set] of Object.entries(eff.relationship_set ?? {})) {
      const prev = relSet[slug];
      relSet[slug] = { ...prev, ...set, flags: { ...prev?.flags, ...set.flags }, memory: { ...prev?.memory, ...set.memory } };
    }
    for (const [k, v] of Object.entries(eff.flag_set ?? {})) if (v === true) flagsToSet.add(k);
    for (const [k, v] of Object.entries(eff.state_set ?? {})) stateSet[k] = v === 'NOW' ? new Date().toISOString() : v;
    for (const [k, v] of Object.entries(eff.stat_set ?? {})) statSet[k] = (statSet[k] ?? 0) + v;
    if (eff.story_beat !== undefined) storyBeat = eff.story_beat;
    if (eff.vault_unlock || eff.alignment_change || eff.grant_credits) rewards.push(source);
  }

  return { flagsToSet: [...flagsToSet], stateSet, statSet, storyBeat, relDelta, relSet, rewards };
}

async function applyRewards(rewards: PlayerRewards, playerId: string, sources: EffectSource[]): Promise<DialogueRewardResult> {
  const result: DialogueRewardResult = {};
  for (const { claim, effects } of sources) {
    if (effects?.vault_unlock) {
      const item = await rewards.unlockVaultItem(playerId, effects.vault_unlock);
      // Thrown inside the caller's transaction, so nothing already applied is kept.
      if (!item) throw new DialogueChoiceError('vault_item_missing', `vault item '${effects.vault_unlock}' does not exist`);
      if (item.isNew) (result.unlockedVaultItems ??= []).push({ id: item.id, title: item.title });
    }
    if (effects?.grant_credits && (await rewards.grantCredits(playerId, claim, effects.grant_credits))) {
      (result.grantedCredits ??= []).push(effects.grant_credits);
    }
    if (effects?.alignment_change) {
      await rewards.setAlignment(playerId, effects.alignment_change);
      result.alignmentChange = effects.alignment_change;
    }
  }
  return result;
}

/** Where the player stands in this revision. A `finished` dialogue can be started over if its root gates allow it. */
export function dialogueCursor(
  dialogue: DialogueDef, progress: DialogueProgress | undefined, revisionId: string,
): { nodeId?: string; finished: boolean } {
  if (progress?.revisionId !== revisionId) return { finished: false };
  const node = dialogue.nodes[progress.currentNodeId];
  return { nodeId: progress.currentNodeId, finished: node !== undefined && (node.is_end === true || !node.choices?.length) };
}

/**
 * Validates choice reachability (R11) and applies choice + destination node effects
 * (flags, time_block_cost on the run's clock, and progress cursor).
 * Pass a transaction-bound `ports` (e.g. via `runInTransaction`) for atomic persistence.
 */
export async function applyDialogueChoice(
  ports: DialogueEffectPorts,
  input: ApplyDialogueChoiceInput,
): Promise<ApplyDialogueChoiceResult> {
  const apply = () => applyLockedChoice(ports, input);
  return ports.runs.runExclusive ? ports.runs.runExclusive(input.gameId, apply) : apply();
}

async function applyLockedChoice(ports: DialogueEffectPorts, input: ApplyDialogueChoiceInput): Promise<ApplyDialogueChoiceResult> {
  const { dialogue, playerId, gameId, revisionId, choiceId } = input;
  await ports.runs.assertPlayable(playerId, gameId);
  // Acquire the progress lock before reading flags so serialized concurrent choices see committed flags.
  const existingProgress = await ports.progress.get(playerId, gameId, dialogue.slug, { forUpdate: true });
  const trueFlags = await ports.flags.getTrueFlags(playerId, gameId);
  const cursor = dialogueCursor(dialogue, existingProgress, revisionId);
  const resumeAt = cursor.finished && input.restart ? undefined : cursor.nodeId;
  const previousNodeId = resumeAt ?? dialogue.start_node_id;

  if (input.currentNodeId !== undefined && input.currentNodeId !== previousNodeId) {
    throw new DialogueChoiceError(
      'cursor_mismatch',
      `submitted currentNodeId '${input.currentNodeId}' does not match cursor '${previousNodeId}'`,
    );
  }

  const gatePorts = { progress: ports.progress, relationships: ports.world?.relationships };
  const before = await loadGateContext(gatePorts, playerId, gameId);
  // Only the first choice checks the root gates: most dialogues close themselves with a flag set part-way through.
  if (resumeAt === undefined && !isOpen(dialogue, trueFlags, before)) {
    throw new DialogueChoiceError('dialogue_unavailable', `dialogue '${dialogue.slug}' is not open to this player`);
  }

  const { choice, nextNode } = validateDialogueChoice(dialogue, previousNodeId, choiceId, trueFlags, before);
  const { flagsToSet, stateSet, statSet, storyBeat, relDelta, relSet, rewards } = collectEffects([
    // Serving a dialogue is read-only, so the opening node's effects land with the first choice.
    ...(resumeAt !== undefined ? [] : [{ claim: claimKey(dialogue.slug, 'node', previousNodeId), effects: dialogue.nodes[previousNodeId].effects }]),
    { claim: claimKey(dialogue.slug, 'choice', previousNodeId, choice.id), effects: choice.effects },
    { claim: claimKey(dialogue.slug, 'node', nextNode.id), effects: nextNode.effects },
  ]);
  const postChoiceFlags = new Set(trueFlags);
  for (const f of flagsToSet) postChoiceFlags.add(f);

  if (nextNode.condition !== undefined && !evaluate(nextNode.condition, postChoiceFlags)) {
    throw new DialogueChoiceError(
      'target_condition_unmet',
      `condition on destination node '${nextNode.id}' is not met`,
    );
  }

  const timeCost = choice.time_block_cost ?? 0;
  if (timeCost > 0 && !ports.world) {
    throw new DialogueChoiceError(
      'world_ports_required',
      `choice '${choice.id}' has time_block_cost=${timeCost} but no world ports were provided`,
    );
  }

  const hasRelEffects = Object.keys(relDelta).length > 0 || Object.keys(relSet).length > 0;
  if ((hasRelEffects && !ports.world) || (rewards.length > 0 && !ports.rewards)) {
    throw new DialogueChoiceError(
      'world_ports_required',
      `choice '${choice.id}' emits relationship effects or rewards but the ports for them were not provided`,
    );
  }

  // Before the other writes, so an adapter without transactions keeps nothing of a refused choice.
  const clock = timeCost > 0 && ports.world ? await spendTime(ports.world, gameId, timeCost) : undefined;
  if (timeCost > 0 && !clock) {
    throw new DialogueChoiceError('insufficient_time_blocks', `choice '${choice.id}' takes ${timeCost} blocks, more than is left today`);
  }

  const rewardResult = ports.rewards ? await applyRewards(ports.rewards, playerId, rewards) : {};

  const appliedFlags: string[] = [];
  for (const flagSlug of flagsToSet) {
    const res = await ports.flags.setFlag(playerId, gameId, flagSlug);
    if (res === 'set') appliedFlags.push(flagSlug);
  }

  const relationshipDelta =
    hasRelEffects && ports.world
      ? await applyRelationshipDeltas(ports.world.relationships, gameId, relDelta, {
          set: relSet,
          tierOf: input.tierOf,
          day: (await ports.world.clock.get(gameId)).day,
        })
      : undefined;

  // State, stats and story beat are game-wide: gates read values that other dialogues set.
  const mergedState: Record<string, string> = { ...before.state, ...stateSet };
  const mergedStats: Record<string, number> = { ...before.stats };
  for (const [k, delta] of Object.entries(statSet)) {
    mergedStats[k] = (mergedStats[k] ?? 0) + delta;
  }
  const mergedStoryBeat = storyBeat ?? before.storyBeat;

  await ports.progress.upsert({
    playerId,
    gameId,
    dialogueSlug: dialogue.slug,
    currentNodeId: nextNode.id,
    revisionId,
    state: mergedState,
    stats: mergedStats,
    storyBeat: mergedStoryBeat,
  });
  const runEnding = runEndingFor(postChoiceFlags);
  if (runEnding) await ports.runs.recordEnding(playerId, gameId, runEnding);
  const runEnded = clock !== undefined && ports.world !== undefined
    && (await endIfLastDayIsOver(ports.runs, ports.world.clock, playerId, gameId, input.lastDay));

  return {
    previousNodeId,
    choice,
    nextNode,
    availableChoices: getAvailableChoices(dialogue, nextNode.id, postChoiceFlags, await loadGateContext(gatePorts, playerId, gameId)),
    appliedFlags,
    stateSet,
    statSet,
    ...(storyBeat !== undefined ? { storyBeat } : {}),
    ...(clock ? { timeBlocksRemaining: remainingBlocks(clock) } : {}),
    ...(relationshipDelta !== undefined ? { relationshipDelta } : {}),
    ...rewardResult,
    ...(runEnding ? { runEnding } : {}),
    ...(runEnded ? { runEnded } : {}),
  };
}
