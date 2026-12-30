// SC-E9 P0a: runtime-backed drop-in for the legacy dialogue calls in api.ts. It speaks /api/runtime
// (session pin -> active run -> scene/dialogue/choose) and answers in the legacy *tree* shape DialogueUI already
// renders, so the UI is unchanged. Enabled by VITE_RUNTIME_DIALOGUE=true (see DialogueUI).
// Known gaps vs legacy: no mystery side effects, and "resume" only works within the page session.
import { eventBus } from './EventBus';
import { requestRuntime } from './runtimeApi';
import type { DialogueSpeakerInfo } from '../types/dialogue';

interface RtChoice { id: string; text: string; next_node_id: string; time_block_cost?: number }
interface RtNode { id: string; is_end?: boolean; choices?: RtChoice[]; [k: string]: unknown }
interface RtDialogue { available?: boolean; restart?: boolean; currentNode: RtNode; availableChoices: RtChoice[]; speakers?: Record<string, DialogueSpeakerInfo & { id: string }> }
interface RtRun { gameId: string; ending: { heroine: string } | null }
/** `gameId`: the run these choices came from. The page may have moved on to another run since. */
interface Active { gameId: string; slug: string; nodeId: string; choices: RtChoice[]; restart?: boolean }

let revisionId: string | undefined;
let gameId: string | undefined;
let active: Active | null = null;

async function pinned<T>(path: string, init?: RequestInit): Promise<T> {
  if (!revisionId) revisionId = (await requestRuntime<{ revisionId: string }>('/sessions', { method: 'POST' })).revisionId;
  return requestRuntime<T>(path, { ...init, headers: { 'X-Revision-Id': revisionId } });
}

/** There is no run to play in. The player has already been asked what to do about it. */
class NoPlayableRunError extends Error {}

async function newGame(): Promise<string> {
  gameId = (await requestRuntime<{ gameId: string }>('/games', { method: 'POST' })).gameId;
  return gameId;
}

// The server knows which run is active. Only a player who never had one gets one without asking.
async function ensureGame(): Promise<string> {
  if (gameId) return gameId;
  const { run } = await requestRuntime<{ run: RtRun | null }>('/games/active');
  if (run?.ending) {
    askCanon(run.gameId);
    throw new NoPlayableRunError('this run has ended');
  }
  if (run) return (gameId = run.gameId);
  const { runs } = await requestRuntime<{ runs: unknown[] }>('/games');
  if (runs.length === 0) return newGame();
  askNewRun();
  throw new NoPlayableRunError('no active run');
}

const report = (err: unknown): void => console.error('[runtimeDialogue] run request failed', err);

function askNewRun(): void {
  eventBus.emit('ui:show_confirm', {
    id: 'runtime-new-run',
    title: 'Start a new run?',
    message: 'Your last run is over. A new run starts from day 1; past runs are kept.',
    confirmLabel: 'New run',
    cancelLabel: 'Not now',
    onConfirm: () => void newGame().then(() => eventBus.emit('run:started')).catch(report),
  });
}

async function complete(id: string, canon: boolean): Promise<void> {
  try {
    await requestRuntime(`/games/${encodeURIComponent(id)}/complete`, { method: 'POST', body: JSON.stringify({ canon }) });
    gameId = undefined;
    active = null;
  } catch (err) {
    const { message } = err as Error;
    if (message === 'heroine_has_canon' || message === 'protagonist_has_canon') askKeepOpen(id, 'Another run is already canon. ');
    else report(err);
  }
}

// Both answers are final, and Escape counts as "cancel", so "keep open" is confirmed separately. Leaving both prompts
// decides nothing: the server keeps the run waiting and the next conversation asks again.
function askCanon(id: string): void {
  eventBus.emit('ui:show_confirm', {
    id: 'runtime-canon',
    title: 'Run complete',
    message: 'Lock this romance to canon? Later runs will remember it. This cannot be undone.',
    confirmLabel: 'Lock to canon',
    cancelLabel: 'Keep open',
    onConfirm: () => void complete(id, true),
    onCancel: () => askKeepOpen(id),
  });
}

function askKeepOpen(id: string, reason = ''): void {
  // The modal closes itself after calling back, so the next prompt has to wait for that.
  setTimeout(() => eventBus.emit('ui:show_confirm', {
    id: 'runtime-keep-open',
    title: 'Keep it open?',
    message: `${reason}Finish this run without making it canon? This cannot be undone.`,
    confirmLabel: 'Finish run',
    cancelLabel: 'Decide later',
    onConfirm: () => void complete(id, false),
  }), 0);
}

// The remembered run can be over (another tab) or gone (new account or DB): ask the server again, once. Only these exact
// errors mean that: a missing scene or dialogue is also a 404.
const isRunStale = (err: unknown): boolean => {
  const e = err as { status?: number; message?: string };
  return (e?.status === 404 && e.message === 'game not found')
    || (e?.status === 409 && (e.message === 'run_ended' || e.message === 'run_ending_reached'));
};

async function inGame<T>(call: (id: string) => Promise<T>): Promise<T> {
  try { return await call(await ensureGame()); } catch (err) {
    if (!isRunStale(err)) throw err;
    gameId = undefined;
    return call(await ensureGame());
  }
}

/** Turns "no run to play in" into the legacy failure shape. */
async function orNoRun(play: () => Promise<any>): Promise<any> {
  try { return await play(); } catch (err) {
    if (err instanceof NoPlayableRunError) return { success: false, error: err.message };
    throw err;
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
const fetchDialogue = (slug: string): Promise<RtDialogue & { gameId: string }> => inGame(async (id) => ({
  ...(await pinned<RtDialogue>(`/games/${encodeURIComponent(id)}/dialogues/${encodeURIComponent(slug)}`)), gameId: id,
}));

export const startDialogue = (slug: string): Promise<any> => orNoRun(() => openDialogue(slug));

async function openDialogue(slug: string): Promise<any> {
  const d = await fetchDialogue(slug);
  active = { gameId: d.gameId, slug, nodeId: d.currentNode.id, choices: d.availableChoices, restart: d.restart };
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
export const startDialogueWithCharacter = (characterId: string, sceneId: string): Promise<any> =>
  orNoRun(() => openDialogueWithCharacter(characterId, sceneId));

async function openDialogueWithCharacter(characterId: string, sceneId: string): Promise<any> {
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
  return openDialogue(slug);
}

// DialogueUI's tree path passes (treeId, choiceIndex); runtime wants the choice id + cursor.
export const makeDialogueChoice = (_treeId: string, choiceIndex: number | string): Promise<any> => orNoRun(() => choose(choiceIndex));

async function choose(choiceIndex: number | string): Promise<any> {
  if (!active) return { success: false, error: 'no active dialogue' };
  const { gameId: id, slug, nodeId, choices, restart } = active;
  const choice = typeof choiceIndex === 'number' ? choices[choiceIndex] : choices.find((c) => c.id === choiceIndex);
  if (!choice) return { success: false, error: 'unknown choice' };
  // Sent only to the run the choice came from, and never retried in another one, unlike the reads.
  const r = await pinned<{
    nextNode: RtNode; availableChoices: RtChoice[]; timeBlocksRemaining?: number;
    unlockedVaultItems?: Array<{ id: string; title: string }>; alignmentChange?: 'loyalist' | 'fugitive';
    runEnding?: { heroine: string }; runEnded?: true;
  }>(`/games/${encodeURIComponent(id)}/dialogues/${encodeURIComponent(slug)}/choose`, {
    method: 'POST', body: JSON.stringify({ choiceId: choice.id, currentNodeId: nodeId, ...(restart ? { restart } : {}) }),
  }).catch(async (err) => {
    if (!isRunStale(err)) throw err;
    gameId = undefined;
    active = null;
    await ensureGame(); // asks the player if there is something to decide
    throw new NoPlayableRunError('this run has ended');
  });
  if (r.runEnding) askCanon(id);
  else if (r.runEnded) askNewRun();
  const over = r.runEnding !== undefined || r.runEnded === true;
  if (over) gameId = undefined;
  const end = over || isEnd(r.nextNode, r.availableChoices);
  active = end ? null : { gameId: id, slug, nodeId: r.nextNode.id, choices: r.availableChoices };
  return { success: true, data: {
    next_node: legacyNode(r.nextNode, r.availableChoices),
    available_choices: r.availableChoices.map(toLegacyChoice),
    is_end: end,
    // The legacy shape has room for one; the UI only uses it as a "vault changed" signal and reloads the list.
    ...(r.unlockedVaultItems?.[0] ? { unlocked_vault_item: r.unlockedVaultItems[0] } : {}),
    ...(r.alignmentChange ? { alignment_change: r.alignmentChange } : {}),
    ...(r.timeBlocksRemaining !== undefined ? { time_blocks_remaining: r.timeBlocksRemaining } : {}),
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
