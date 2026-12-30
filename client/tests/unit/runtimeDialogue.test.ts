import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: Array<{ path: string; init?: RequestInit }> = [];
let responder: (path: string) => unknown;
vi.mock('../../src/utils/runtimeApi', () => ({
  requestRuntime: async (path: string, init?: RequestInit) => { calls.push({ path, init }); return responder(path); },
}));

import { eventBus } from '../../src/utils/EventBus';
import * as rd from '../../src/utils/runtimeDialogue';

const GAME = '22222222-2222-4222-8222-222222222222';
const choices = [{ id: 'c1', text: 'Hi', next_node_id: 'n2', time_block_cost: 2 }];

const prompts: any[] = [];
eventBus.on('ui:show_confirm', (p: any) => prompts.push(p));
const posts = (path: string) => calls.filter((c) => c.path === path && c.init?.method === 'POST');
const fail = (status: number, message: string) => { throw Object.assign(new Error(message), { status }); };
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  calls.length = 0;
  rd.__resetRuntimeDialogue();
  prompts.length = 0;
  responder = (path) => {
    if (path === '/sessions') return { revisionId: 'rev1' };
    if (path === '/games/active') return { run: null };
    if (path === '/games') return { gameId: GAME, runs: [] };
    if (path.endsWith('/choose')) return { nextNode: { id: 'n2', text: 'bye', is_end: true }, availableChoices: [], timeBlocksRemaining: 42 };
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
    expect(posts('/games')).toHaveLength(1);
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

  /** Overrides the default responder for some paths. */
  const respond = (over: (path: string, init?: RequestInit) => unknown) => {
    const base = responder;
    responder = (path) => over(path, calls.at(-1)?.init) ?? base(path);
  };

  it('continues the run the server says is active instead of creating one', async () => {
    respond((p) => (p === '/games/active' ? { run: { gameId: 'server-run', ending: null } } : undefined));
    expect((await rd.startDialogue('d1')).success).toBe(true);
    expect(calls.some((c) => c.path === '/games/server-run/dialogues/d1')).toBe(true);
    expect(posts('/games')).toHaveLength(0);
  });

  it('a choice that ends the run closes the dialogue and offers a new run, with no canon question', async () => {
    respond((p) => (p.endsWith('/choose')
      ? { nextNode: { id: 'n2', text: 'late' }, availableChoices: choices, timeBlocksRemaining: 0, runEnded: true } : undefined));
    await rd.startDialogue('d1');
    expect((await rd.makeDialogueChoice('d1', 0)).data).toMatchObject({ is_end: true, time_blocks_remaining: 0 });
    expect(prompts.map((p) => p.id)).toEqual(['runtime-new-run']);
    expect((await rd.getActiveDialogue()).success).toBe(false);
  });

  it('with only past runs, asks before starting a new one', async () => {
    respond((p, init) => (p === '/games' && init?.method !== 'POST' ? { runs: [{}] } : undefined));
    expect(await rd.startDialogue('d1')).toEqual({ success: false, error: 'no active run' });
    expect(posts('/games')).toHaveLength(0);
    const started = vi.fn(() => expect(posts('/games')).toHaveLength(1));
    eventBus.once('run:started', started);
    prompts[0].onConfirm();
    await tick();
    expect(started).toHaveBeenCalledTimes(1);
    expect((await rd.startDialogue('d1')).success).toBe(true);
  });

  it.each([[404, 'game not found'], [409, 'run_ended']])('asks the server again, once, when the remembered run answers %i %s', async (status, message) => {
    let current = 'old';
    respond((p) => {
      if (p === '/games/active') return { run: { gameId: current, ending: null } };
      return p.startsWith('/games/old/') && current !== 'old' ? fail(status, message) : undefined;
    });
    await rd.startDialogue('d1');
    current = 'new';
    expect((await rd.startDialogue('d1')).success).toBe(true);
    expect(calls.at(-1)?.path).toBe('/games/new/dialogues/d1');
  });

  it('never replays a choice in a different run', async () => {
    let current = 'old';
    respond((p) => {
      if (p === '/games/active') return { run: { gameId: current, ending: null } };
      return p.startsWith('/games/old/') && p.endsWith('/choose') ? fail(409, 'run_ended') : undefined;
    });
    await rd.startDialogue('d1');
    current = 'new';
    expect(await rd.makeDialogueChoice('d1', 0)).toEqual({ success: false, error: 'this run has ended' });
    expect(calls.filter((c) => c.path.endsWith('/choose')).map((c) => c.path)).toEqual(['/games/old/dialogues/d1/choose']);
  });

  it('sends a choice to the run it was shown for, even after the page moved to another run', async () => {
    let current = 'old';
    let release = (): void => undefined;
    respond((p) => {
      if (p === '/games/active') return { run: { gameId: current, ending: null } };
      if (p === '/games/old/dialogues/slow') return new Promise((r) => { release = () => r({ currentNode: { id: 'n1' }, availableChoices: choices }); });
      if (p.startsWith('/games/old/')) return fail(409, 'run_ended');
      return undefined;
    });
    const slow = rd.startDialogue('slow');
    await tick();
    current = 'new';
    await rd.startDialogue('d1'); // the old run answers 409, so the page switches to the new one
    release();
    await slow;
    expect((await rd.makeDialogueChoice('slow', 0)).success).toBe(false);
    expect(calls.filter((c) => c.path.endsWith('/choose')).map((c) => c.path)).toEqual(['/games/old/dialogues/slow/choose']);
  });

  it('does NOT look for another run on a 404 for missing content', async () => {
    respond((p) => (p.includes('/dialogues/') ? fail(404, 'artifact_not_in_revision') : undefined));
    await expect(rd.startDialogue('missing')).rejects.toThrow('artifact_not_in_revision');
    expect(calls.filter((c) => c.path === '/games/active')).toHaveLength(1);
  });

  describe('when a choice reaches the ending', () => {
    const completions = () => posts(`/games/${GAME}/complete`).map((c) => JSON.parse(c.init!.body as string));
    const reachEnding = async () => {
      respond((p) => (p.endsWith('/choose')
        ? { nextNode: { id: 'n2', is_end: true }, availableChoices: [], runEnding: { heroine: 'camila_santander' } } : undefined));
      await rd.startDialogue('d1');
      return rd.makeDialogueChoice('d1', 0);
    };

    it('offers to lock it to canon', async () => {
      expect((await reachEnding()).data.is_end).toBe(true);
      prompts[0].onConfirm();
      await tick();
      expect(completions()).toEqual([{ canon: true }]);
    });

    it('needs a second yes to keep it open, so Escape settles nothing', async () => {
      await reachEnding();
      prompts[0].onCancel();
      await tick();
      expect(completions()).toEqual([]);
      prompts[1].onConfirm();
      await tick();
      expect(completions()).toEqual([{ canon: false }]);
    });

    it('offers to keep it open when another run is already canon', async () => {
      await reachEnding();
      respond((p) => (p.endsWith('/complete') ? fail(409, 'heroine_has_canon') : undefined));
      prompts[0].onConfirm();
      await tick();
      await tick();
      expect(prompts.map((p) => p.id)).toEqual(['runtime-canon', 'runtime-keep-open']);
    });

    it('asks again next time if it was left undecided', async () => {
      respond((p) => (p === '/games/active' ? { run: { gameId: GAME, ending: { heroine: 'camila_santander' } } } : undefined));
      expect((await rd.startDialogue('d1')).success).toBe(false);
      expect(prompts.map((p) => p.id)).toEqual(['runtime-canon']);
    });
  });

  const sceneWith = (refs: string[]) => (p: string) =>
    p === '/sessions' ? { revisionId: 'r' } : p === '/games/active' ? { run: { gameId: GAME, ending: null } }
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
    p === '/sessions' ? { revisionId: 'r' } : p === '/games/active' ? { run: { gameId: GAME, ending: null } }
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
