// api/runtime/src/resolve/dialogue.ts
// SC-505 (choice reachability validation, R11) & SC-506 (transactional effect application).
// DB-free: persistence is injected through ports.

import {
  evaluate,
  type DialogueChoiceDef,
  type DialogueDef,
  type DialogueEffects,
  type DialogueNodeDef,
} from '@las-flores/api-contracts';
import type { WorldPorts } from '../effects/ports.js';
import { advanceTime, type TickResult } from '../effects/tick.js';
import type { DialogueProgressRepository, GameFlagRepository } from '../state/ports.js';

export type DialogueChoiceErrorCode =
  | 'node_not_found'
  | 'node_condition_unmet'
  | 'choice_not_on_node'
  | 'choice_condition_unmet'
  | 'target_node_not_found';

export class DialogueChoiceError extends Error {
  constructor(
    readonly code: DialogueChoiceErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = 'DialogueChoiceError';
  }
}

/** Returns all choices on `nodeId` whose `condition` evaluates true under `trueFlags`. */
export function getAvailableChoices(
  dialogue: DialogueDef,
  nodeId: string,
  trueFlags: ReadonlySet<string>,
): DialogueChoiceDef[] {
  const node = dialogue.nodes[nodeId];
  if (!node) {
    throw new DialogueChoiceError('node_not_found', `node '${nodeId}' does not exist in dialogue '${dialogue.slug}'`);
  }
  return (node.choices ?? []).filter((c) => c.condition === undefined || evaluate(c.condition, trueFlags));
}

/** BFS reachability check from `fromNodeId` to `targetNodeId` following only condition-satisfied choices. */
export function isNodeReachable(
  dialogue: DialogueDef,
  fromNodeId: string,
  targetNodeId: string,
  trueFlags: ReadonlySet<string>,
): boolean {
  if (!dialogue.nodes[fromNodeId] || !dialogue.nodes[targetNodeId]) return false;
  const visited = new Set<string>();
  const queue: string[] = [fromNodeId];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (id === targetNodeId) return true;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = dialogue.nodes[id];
    if (!node) continue;
    if (node.condition !== undefined && !evaluate(node.condition, trueFlags)) continue;
    for (const c of node.choices ?? []) {
      if (c.condition === undefined || evaluate(c.condition, trueFlags)) {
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
  if (choice.condition !== undefined && !evaluate(choice.condition, trueFlags)) {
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

export interface DialogueEffectPorts {
  flags: Pick<GameFlagRepository, 'getTrueFlags' | 'setFlag'>;
  progress: DialogueProgressRepository;
  world?: WorldPorts;
}

export interface ApplyDialogueChoiceInput {
  dialogue: DialogueDef;
  playerId: string;
  gameId: string;
  revisionId: string;
  choiceId: string;
  /** Optional explicit node; defaults to persisted progress or `dialogue.start_node_id`. */
  currentNodeId?: string;
}

export interface ApplyDialogueChoiceResult {
  previousNodeId: string;
  choice: DialogueChoiceDef;
  nextNode: DialogueNodeDef;
  availableChoices: DialogueChoiceDef[];
  appliedFlags: string[];
  stateSet: Record<string, string>;
  statSet: Record<string, number>;
  storyBeat?: string;
  tickResult?: TickResult;
}

function collectEffects(
  list: Array<DialogueEffects | undefined>,
): { flagsToSet: string[]; stateSet: Record<string, string>; statSet: Record<string, number>; storyBeat?: string } {
  const flagsToSet: string[] = [];
  const stateSet: Record<string, string> = {};
  const statSet: Record<string, number> = {};
  let storyBeat: string | undefined;

  for (const eff of list) {
    if (!eff) continue;
    if (eff.flag_set) {
      for (const [k, v] of Object.entries(eff.flag_set)) {
        if (v === true) flagsToSet.push(k);
      }
    }
    if (eff.state_set) Object.assign(stateSet, eff.state_set);
    if (eff.stat_set) {
      for (const [k, v] of Object.entries(eff.stat_set)) {
        statSet[k] = (statSet[k] ?? 0) + v;
      }
    }
    if (eff.story_beat !== undefined) storyBeat = eff.story_beat;
  }

  return { flagsToSet: [...new Set(flagsToSet)], stateSet, statSet, storyBeat };
}

/**
 * Validates choice reachability (R11) and applies choice + destination node effects
 * (flags, time_block_cost via World Tick, and progress cursor).
 * Pass a transaction-bound `ports` (e.g. via `runInTransaction`) for atomic persistence.
 */
export async function applyDialogueChoice(
  ports: DialogueEffectPorts,
  input: ApplyDialogueChoiceInput,
): Promise<ApplyDialogueChoiceResult> {
  const { dialogue, playerId, gameId, revisionId, choiceId } = input;
  const trueFlags = await ports.flags.getTrueFlags(playerId, gameId);
  const existingProgress = await ports.progress.get(playerId, gameId, dialogue.slug);
  const previousNodeId = input.currentNodeId ?? existingProgress?.currentNodeId ?? dialogue.start_node_id;

  const { choice, nextNode } = validateDialogueChoice(dialogue, previousNodeId, choiceId, trueFlags);
  const { flagsToSet, stateSet, statSet, storyBeat } = collectEffects([choice.effects, nextNode.effects]);

  const appliedFlags: string[] = [];
  const updatedFlags = new Set(trueFlags);
  for (const flagSlug of flagsToSet) {
    const res = await ports.flags.setFlag(playerId, gameId, flagSlug);
    updatedFlags.add(flagSlug);
    if (res === 'set') appliedFlags.push(flagSlug);
  }

  let tickResult: TickResult | undefined;
  if (choice.time_block_cost !== undefined && choice.time_block_cost > 0 && ports.world) {
    tickResult = await advanceTime(ports.world, gameId, choice.time_block_cost);
  }

  await ports.progress.upsert({
    playerId,
    gameId,
    dialogueSlug: dialogue.slug,
    currentNodeId: nextNode.id,
    revisionId,
  });

  return {
    previousNodeId,
    choice,
    nextNode,
    availableChoices: getAvailableChoices(dialogue, nextNode.id, updatedFlags),
    appliedFlags,
    stateSet,
    statSet,
    ...(storyBeat !== undefined ? { storyBeat } : {}),
    ...(tickResult !== undefined ? { tickResult } : {}),
  };
}
