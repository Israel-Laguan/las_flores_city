import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: Array<{ path: string; init?: RequestInit }> = [];
let responder: (path: string) => unknown;
vi.mock('../../src/utils/runtimeApi', () => ({
  requestRuntime: async (path: string, init?: RequestInit) => { calls.push({ path, init }); return responder(path); },
}));

import * as rd from '../../src/utils/runtimeDialogue';

const GAME = '22222222-2222-4222-8222-222222222222';
const choices = [{ id: 'c1', text: 'Hi', next_node_id: 'n2', time_block_cost: 2 }];

beforeEach(() => {
  calls.length = 0;
  rd.__resetRuntimeDialogue();
  window.localStorage.clear();
  responder = (path) => {
    if (path === '/sessions') return { revisionId: 'rev1' };
    if (path === '/games') return { gameId: GAME };
    if (path.endsWith('/choose')) return { nextNode: { id: 'n2', text: 'bye', is_end: true }, availableChoices: [], tickResult: { clock: { timeBlocks: 6 } } };
    return { currentNode: { id: 'n1', text: 'yo' }, availableChoices: choices };
  };
});

describe('runtimeDialogue', () => {
  it('pins the revision, mints a game once, and returns the legacy tree shape', async () => {
    const r = await rd.startDialogue('d1');
    expect(r.data.tree).toEqual({ id: 'd1' });
    expect(r.data.available_choices[0].time_block_cost).toEqual({ amount: 2, description: 'Time' });
    expect(calls.find((c) => c.path.includes('/dialogues/d1'))?.init?.headers).toEqual({ 'X-Revision-Id': 'rev1' });
    await rd.startDialogue('d1');
    expect(calls.filter((c) => c.path === '/games')).toHaveLength(1);
  });

  it('maps a choice index to choiceId + cursor and reports end and remaining time', async () => {
    await rd.startDialogue('d1');
    const r = await rd.makeDialogueChoice('d1', 0);
    const choose = calls.find((c) => c.path.endsWith('/choose'))!;
    expect(JSON.parse(choose.init!.body as string)).toEqual({ choiceId: 'c1', currentNodeId: 'n1' });
    expect(r.data.is_end).toBe(true);
    expect(r.data.time_blocks_remaining).toBe(42);
    expect((await rd.getActiveDialogue()).success).toBe(false);
  });

  it('retries once with a fresh game when the stored game 404s', async () => {
    window.localStorage.setItem('lf_runtime_game_id', 'stale');
    let first = true;
    const base = responder;
    responder = (path) => {
      if (path.includes('/games/stale/') && first) { first = false; throw Object.assign(new Error('game not found'), { status: 404 }); }
      return base(path);
    };
    const r = await rd.startDialogue('d1');
    expect(r.success).toBe(true);
    expect(window.localStorage.getItem('lf_runtime_game_id')).toBe(GAME);
  });

  it('does NOT replace the stored game on a 404 for missing content', async () => {
    window.localStorage.setItem('lf_runtime_game_id', 'kept');
    const base = responder;
    responder = (path) => {
      if (path.includes('/dialogues/')) throw Object.assign(new Error('artifact_not_in_revision'), { status: 404 });
      return base(path);
    };
    await expect(rd.startDialogue('missing')).rejects.toThrow('artifact_not_in_revision');
    expect(window.localStorage.getItem('lf_runtime_game_id')).toBe('kept');
    expect(calls.filter((c) => c.path === '/games')).toHaveLength(0);
  });

  const sceneWith = (refs: string[]) => (p: string) =>
    p === '/sessions' ? { revisionId: 'r' } : p === '/games' ? { gameId: GAME }
      : p.includes('/scenes/') ? { scene: { dialogue_refs: refs } }
      : { currentNode: { id: 'n1', text: 'yo' }, availableChoices: choices };

  it('fails cleanly when a scene has no dialogue', async () => {
    responder = sceneWith([]);
    expect((await rd.startDialogueWithCharacter('c', 's')).success).toBe(false);
  });

  it('uses the only dialogue; with several picks the one naming the character; otherwise refuses', async () => {
    responder = sceneWith(['only_one']);
    expect((await rd.startDialogueWithCharacter('diego', 's')).data.tree.id).toBe('only_one');
    responder = sceneWith(['dialogue_sofia_intro', 'dialogue_diego_intro']);
    expect((await rd.startDialogueWithCharacter('diego', 's')).data.tree.id).toBe('dialogue_diego_intro');
    const ambiguous = await rd.startDialogueWithCharacter('nobody', 's');
    expect(ambiguous.success).toBe(false);
    expect(ambiguous.error).toMatch(/ambiguous/);
  });

  it('passes speakers through and picks by speaker UUID when no slug names the character', async () => {
    const DIEGO = '44444444-4444-4444-8444-444444444444';
    const speakersOf: Record<string, unknown> = {
      talk_a: { sofia: { id: 'other', name: 'Sofia' } },
      talk_b: { diego: { id: DIEGO, name: 'Diego', portrait_urls: [{ url: 'p.png' }] } },
    };
    const base = sceneWith(['talk_a', 'talk_b']);
    responder = (p) => p.includes('/dialogues/')
      ? { currentNode: { id: 'n1', text: 'yo' }, availableChoices: choices, speakers: speakersOf[p.split('/dialogues/')[1]] }
      : base(p);
    const r = await rd.startDialogueWithCharacter(DIEGO, 's');
    expect(r.data.tree.id).toBe('talk_b');
    expect(r.data.speakers).toEqual(speakersOf.talk_b);
    expect((await rd.startDialogueWithCharacter('55555555-5555-4555-8555-555555555555', 's')).error).toMatch(/ambiguous/);
  });

  const LOC = '33333333-3333-4333-8333-333333333333';
  const atLocation = (scenes: Record<string, string[]>) => (p: string) =>
    p === '/sessions' ? { revisionId: 'r' } : p === '/games' ? { gameId: GAME }
      : p.endsWith(`/locations/${LOC}/scenes`) ? { scenes: Object.keys(scenes) }
      : p.includes('/scenes/') ? { scene: { dialogue_refs: scenes[decodeURIComponent(p.split('/scenes/')[1])] } }
      : { currentNode: { id: 'n1', text: 'yo' }, availableChoices: choices };

  it('maps a legacy location UUID to its runtime scenes before picking the dialogue', async () => {
    responder = atLocation({ cafe_morning: ['dialogue_diego_intro'] });
    const r = await rd.startDialogueWithCharacter('diego', LOC);
    expect(r.data.tree.id).toBe('dialogue_diego_intro');
    expect(calls.map((c) => c.path)).toEqual(expect.arrayContaining([
      `/games/${GAME}/locations/${LOC}/scenes`, `/games/${GAME}/scenes/cafe_morning`,
    ]));
  });

  it('a location with no runtime scene fails cleanly', async () => {
    responder = atLocation({});
    expect((await rd.startDialogueWithCharacter('diego', LOC)).success).toBe(false);
  });

  it('unions dialogue refs across several scenes at one location and picks by character', async () => {
    responder = atLocation({ s_a: ['dialogue_sofia_intro'], s_b: ['dialogue_diego_intro'] });
    expect((await rd.startDialogueWithCharacter('diego', LOC)).data.tree.id).toBe('dialogue_diego_intro');
  });

  it('never picks a dialogue whose gates are closed', async () => {
    const ID = '44444444-4444-4444-8444-444444444444';
    const base = sceneWith(['act_1', 'act_2']);
    const speakers = { diego: { id: ID, name: 'Diego' } };
    const closed = new Set(['act_1']);
    responder = (p) => p.includes('/dialogues/')
      ? { available: !closed.has(p.split('/dialogues/')[1]), currentNode: { id: 'n1', text: 'yo' }, availableChoices: choices, speakers }
      : base(p);
    expect((await rd.startDialogueWithCharacter(ID, 's')).data.tree.id).toBe('act_2');
    closed.add('act_2');
    expect((await rd.startDialogueWithCharacter(ID, 's')).success).toBe(false);
  });

  it('asks to start a finished dialogue over', async () => {
    const base = responder;
    responder = (p) => (p.endsWith('/dialogues/d1') ? { ...(base(p) as object), restart: true } : base(p));
    await rd.startDialogue('d1');
    await rd.makeDialogueChoice('d1', 0);
    const sent = calls.filter((c) => c.path.endsWith('/choose')).map((c) => JSON.parse(c.init!.body as string));
    expect(sent).toEqual([{ choiceId: 'c1', currentNodeId: 'n1', restart: true }]);
  });

  it('reports vault and alignment changes the way the legacy UI expects', async () => {
    const base = responder;
    responder = (p) => p.endsWith('/choose')
      ? { nextNode: { id: 'n2', text: 'bye', is_end: true }, availableChoices: [], unlockedVaultItems: [{ id: 'v', title: 'V' }], alignmentChange: 'fugitive' }
      : base(p);
    await rd.startDialogue('d1');
    expect((await rd.makeDialogueChoice('d1', 0)).data).toMatchObject({ unlocked_vault_item: { id: 'v', title: 'V' }, alignment_change: 'fugitive' });
  });
});
