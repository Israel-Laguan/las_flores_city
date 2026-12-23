// SC-E9 P0a: runtime-backed drop-in for the legacy dialogue calls in api.ts. It speaks /api/runtime
// (session pin -> game -> scene/dialogue/choose) and answers in the legacy *tree* shape DialogueUI already
// renders, so the UI is unchanged. Enabled by VITE_RUNTIME_DIALOGUE=true (see DialogueUI).
// Known gaps vs legacy: no mystery side effects, and "resume" only works within the page session.
import { requestRuntime } from './runtimeApi';
import type { DialogueSpeakerInfo } from '../types/dialogue';

const GAME_KEY = 'lf_runtime_game_id';
const BLOCKS_PER_DAY = 48; // legacy time_blocks is *remaining*; runtime's is elapsed (see identity-bridge spike)

interface RtChoice { id: string; text: string; next_node_id: string; time_block_cost?: number }
interface RtNode { id: string; is_end?: boolean; choices?: RtChoice[]; [k: string]: unknown }
interface RtDialogue { available?: boolean; restart?: boolean; currentNode: RtNode; availableChoices: RtChoice[]; speakers?: Record<string, DialogueSpeakerInfo & { id: string }> }
interface Active { slug: string; nodeId: string; choices: RtChoice[]; restart?: boolean }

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

// A stored game can be gone (new account/DB). Only the handler's exact "game not found" 404 means that: a missing
// scene or dialogue is also a 404 and must not replace the stored game.
const isGameMissing = (err: unknown): boolean => {
  const e = err as { status?: number; message?: string };
  return e?.status === 404 && e.message === 'game not found';
};

async function inGame<T>(call: (id: string) => Promise<T>): Promise<T> {
  try { return await call(await ensureGame()); } catch (err) {
    if (!isGameMissing(err) || !gameId) throw err;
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

// Read-only on the server: fetching a dialogue does not start or advance it.
const fetchDialogue = (slug: string): Promise<RtDialogue> => inGame((id) => pinned<RtDialogue>(
  `/games/${encodeURIComponent(id)}/dialogues/${encodeURIComponent(slug)}`));

export async function startDialogue(slug: string): Promise<any> {
  const d = await fetchDialogue(slug);
  active = { slug, nodeId: d.currentNode.id, choices: d.availableChoices, restart: d.restart };
  return { success: true, data: {
    tree: { id: slug },
    current_node: legacyNode(d.currentNode, d.availableChoices),
    available_choices: d.availableChoices.map(toLegacyChoice),
    speakers: d.speakers,
  } };
}

// Like legacy, a dialogue whose own gates are closed (not unlocked yet, or already played) is never picked.
async function openDialogues(refs: string[]): Promise<Map<string, RtDialogue>> {
  const dialogues = await Promise.all(refs.map(fetchDialogue));
  return new Map(refs.map((ref, i) => [ref, dialogues[i]] as const).filter(([, d]) => d.available !== false));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type SceneRes = { scene?: { dialogue_refs?: string[] }; dialogue_refs?: string[] };

// Legacy starts by (character, scene); the runtime serves dialogues by slug. `sceneId` is normally the legacy
// location UUID, which the runtime maps to the scenes authored at that location; a non-UUID is taken as a scene
// slug. One ref -> use it; several -> take the one whose slug names the character, else the first one (authored
// order) the character speaks in, else refuse rather than open the wrong conversation.
export async function startDialogueWithCharacter(characterId: string, sceneId: string): Promise<any> {
  const refs = await inGame(async (id) => {
    const g = `/games/${encodeURIComponent(id)}`;
    const slugs = UUID.test(sceneId)
      ? (await pinned<{ scenes: string[] }>(`${g}/locations/${encodeURIComponent(sceneId)}/scenes`)).scenes
      : [sceneId];
    const scenes = await Promise.all(slugs.map((s) => pinned<SceneRes>(`${g}/scenes/${encodeURIComponent(s)}`)));
    return [...new Set(scenes.flatMap((r) => r.scene?.dialogue_refs ?? r.dialogue_refs ?? []))];
  });
  if (refs.length === 0) return { success: false, error: 'scene has no dialogue' };
  const dialogues = await openDialogues(refs);
  const open = [...dialogues.keys()];
  if (open.length === 0) return { success: false, error: 'no dialogue is available now' };
  const slug = refs.length === 1 ? refs[0]
    : open.find((r) => r.toLowerCase().includes(characterId.toLowerCase()))
      ?? open.find((r) => Object.values(dialogues.get(r)?.speakers ?? {}).some((s) => s.id === characterId));
  if (!slug) return { success: false, error: 'ambiguous dialogue: scene has several and none features the character' };
  return startDialogue(slug);
}

// DialogueUI's tree path passes (treeId, choiceIndex); runtime wants the choice id + cursor.
export async function makeDialogueChoice(_treeId: string, choiceIndex: number | string): Promise<any> {
  if (!active) return { success: false, error: 'no active dialogue' };
  const { slug, nodeId, choices, restart } = active;
  const choice = typeof choiceIndex === 'number' ? choices[choiceIndex] : choices.find((c) => c.id === choiceIndex);
  if (!choice) return { success: false, error: 'unknown choice' };
  const r = await inGame((id) => pinned<{
    nextNode: RtNode; availableChoices: RtChoice[]; tickResult?: { clock: { timeBlocks: number } };
    unlockedVaultItems?: Array<{ id: string; title: string }>; alignmentChange?: 'loyalist' | 'fugitive';
  }>(`/games/${encodeURIComponent(id)}/dialogues/${encodeURIComponent(slug)}/choose`, {
    method: 'POST', body: JSON.stringify({ choiceId: choice.id, currentNodeId: nodeId, ...(restart ? { restart } : {}) }),
  }));
  const end = isEnd(r.nextNode, r.availableChoices);
  active = end ? null : { slug, nodeId: r.nextNode.id, choices: r.availableChoices };
  return { success: true, data: {
    next_node: legacyNode(r.nextNode, r.availableChoices),
    available_choices: r.availableChoices.map(toLegacyChoice),
    is_end: end,
    // The legacy shape has room for one; the UI only uses it as a "vault changed" signal and reloads the list.
    ...(r.unlockedVaultItems?.[0] ? { unlocked_vault_item: r.unlockedVaultItems[0] } : {}),
    ...(r.alignmentChange ? { alignment_change: r.alignmentChange } : {}),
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
