// SC-E9 P0a: runtime-backed drop-in for the legacy dialogue calls in api.ts. It speaks /api/runtime
// (session pin -> game -> scene/dialogue/choose) and answers in the legacy *tree* shape DialogueUI already
// renders, so the UI is unchanged. Enabled by VITE_RUNTIME_DIALOGUE=true (see DialogueUI).
// Known gaps vs legacy: no `speakers` map (portraits), no vault/mystery/alignment side effects,
// no chunk prefetch, and "resume" only works within the page session.
import { requestRuntime } from './runtimeApi';

const GAME_KEY = 'lf_runtime_game_id';
const BLOCKS_PER_DAY = 48; // legacy time_blocks is *remaining*; runtime's is elapsed (see identity-bridge spike)

interface RtChoice { id: string; text: string; next_node_id: string; time_block_cost?: number }
interface RtNode { id: string; is_end?: boolean; choices?: RtChoice[]; [k: string]: unknown }
interface Active { slug: string; nodeId: string; choices: RtChoice[] }

let revisionId: string | undefined;
let gameId: string | undefined;
let active: Active | null = null;

const storage = (): Storage | undefined => { try { return window.localStorage; } catch { return undefined; } };

async function pinned<T>(path: string, init?: RequestInit): Promise<T> {
  if (!revisionId) revisionId = (await requestRuntime<{ revisionId: string }>('/sessions', { method: 'POST' })).revisionId;
  return requestRuntime<T>(path, { ...init, headers: { 'X-Revision-Id': revisionId } });
}

async function ensureGame(): Promise<string> {
  if (gameId) return gameId;
  gameId = storage()?.getItem(GAME_KEY) ?? undefined;
  if (!gameId) await newGame();
  return gameId as string;
}

async function newGame(): Promise<void> {
  gameId = (await requestRuntime<{ gameId: string }>('/games', { method: 'POST' })).gameId;
  try { storage()?.setItem(GAME_KEY, gameId); } catch { /* private mode: game lives for this page only */ }
}

// A stored game can be gone (new account/DB): 404 once -> mint a fresh game and retry.
async function inGame<T>(call: (id: string) => Promise<T>): Promise<T> {
  try { return await call(await ensureGame()); } catch (err) {
    if ((err as { status?: number }).status !== 404 || !gameId) throw err;
    storage()?.removeItem(GAME_KEY);
    await newGame();
    return call(gameId as string);
  }
}

// Runtime choice cost is a bare number; the legacy UI expects { amount, description }.
const toLegacyChoice = (c: RtChoice) => ({
  id: c.id,
  text: c.text,
  next_node_id: c.next_node_id,
  ...(c.time_block_cost ? { time_block_cost: { amount: c.time_block_cost, description: 'Time' } } : {}),
});

const isEnd = (node: RtNode, choices: RtChoice[]) => node.is_end === true || choices.length === 0;

function legacyNode(node: RtNode, choices: RtChoice[]) {
  return { ...node, choices: choices.map(toLegacyChoice) };
}

export async function startDialogue(slug: string): Promise<any> {
  const d = await inGame((id) => pinned<{ currentNode: RtNode; availableChoices: RtChoice[] }>(
    `/games/${encodeURIComponent(id)}/dialogues/${encodeURIComponent(slug)}`));
  active = { slug, nodeId: d.currentNode.id, choices: d.availableChoices };
  return { success: true, data: {
    tree: { id: slug },
    current_node: legacyNode(d.currentNode, d.availableChoices),
    available_choices: d.availableChoices.map(toLegacyChoice),
  } };
}

// Legacy starts by (character, scene); the runtime serves dialogues by slug, so resolve the scene's
// dialogue_refs. shortcut: takes the first ref, upgrade once refs carry a speaker/character tag.
export async function startDialogueWithCharacter(_characterId: string, sceneId: string): Promise<any> {
  const res = await inGame((id) => pinned<{ scene?: { dialogue_refs?: string[] }; dialogue_refs?: string[] }>(
    `/games/${encodeURIComponent(id)}/scenes/${encodeURIComponent(sceneId)}`));
  const slug = (res.scene?.dialogue_refs ?? res.dialogue_refs ?? [])[0];
  if (!slug) return { success: false, error: 'scene has no dialogue' };
  return startDialogue(slug);
}

// DialogueUI's tree path passes (treeId, choiceIndex); runtime wants the choice id + cursor.
export async function makeDialogueChoice(_treeId: string, choiceIndex: number | string): Promise<any> {
  if (!active) return { success: false, error: 'no active dialogue' };
  const { slug, nodeId, choices } = active;
  const choice = typeof choiceIndex === 'number' ? choices[choiceIndex] : choices.find((c) => c.id === choiceIndex);
  if (!choice) return { success: false, error: 'unknown choice' };
  const r = await inGame((id) => pinned<{
    nextNode: RtNode; availableChoices: RtChoice[]; tickResult?: { clock: { timeBlocks: number } };
  }>(`/games/${encodeURIComponent(id)}/dialogues/${encodeURIComponent(slug)}/choose`, {
    method: 'POST', body: JSON.stringify({ choiceId: choice.id, currentNodeId: nodeId }),
  }));
  const end = isEnd(r.nextNode, r.availableChoices);
  active = end ? null : { slug, nodeId: r.nextNode.id, choices: r.availableChoices };
  return { success: true, data: {
    next_node: legacyNode(r.nextNode, r.availableChoices),
    available_choices: r.availableChoices.map(toLegacyChoice),
    is_end: end,
    ...(r.tickResult ? { time_blocks_remaining: BLOCKS_PER_DAY - r.tickResult.clock.timeBlocks } : {}),
  } };
}

export async function getActiveDialogue(): Promise<any> {
  return active ? startDialogue(active.slug) : { success: false };
}

export async function endDialogue(): Promise<any> { active = null; return { success: true }; }

// Interface parity with api.ts; chunk prefetch has no runtime equivalent.
export function makeDialogueChoiceBackground(): void {}

/** test hook */
export function __resetRuntimeDialogue(): void { revisionId = undefined; gameId = undefined; active = null; }
