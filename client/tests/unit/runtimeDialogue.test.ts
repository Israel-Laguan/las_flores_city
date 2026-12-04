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
      if (path.includes('/games/stale/') && first) { first = false; throw Object.assign(new Error('nf'), { status: 404 }); }
      return base(path);
    };
    const r = await rd.startDialogue('d1');
    expect(r.success).toBe(true);
    expect(window.localStorage.getItem('lf_runtime_game_id')).toBe(GAME);
  });

  it('fails cleanly when a scene has no dialogue', async () => {
    responder = (p) => (p === '/sessions' ? { revisionId: 'r' } : p === '/games' ? { gameId: GAME } : { scene: { dialogue_refs: [] } });
    expect((await rd.startDialogueWithCharacter('c', 's')).success).toBe(false);
  });
});
