import { describe, expect, test } from '@jest/globals';
import { DIALOGUE_SCHEMA_VERSION, flag, type DialogueDef } from '@las-flores/api-contracts';
import { inMemoryWorld } from '../effects/in-memory.js';
import {
  InMemoryDialogueProgressRepository,
  InMemoryGameFlagRepository,
  InMemoryGameRepository,
} from '../state/in-memory.js';
import {
  DialogueChoiceError,
  applyDialogueChoice,
  getAvailableChoices,
  isNodeReachable,
  validateDialogueChoice,
} from './dialogue.js';

const sampleDialogue: DialogueDef = {
  schema_version: DIALOGUE_SCHEMA_VERSION,
  slug: 'camila_intro',
  title: 'Camila Intro',
  start_node_id: 'n1',
  nodes: {
    n1: {
      id: 'n1',
      type: 'character',
      speaker_id: 'camila',
      text: 'Hello.',
      choices: [
        {
          id: 'open',
          text: 'Nice to meet you',
          next_node_id: 'n2',
          time_block_cost: 2,
          effects: { flag_set: { met_camila: true }, stat_set: { trust: 1 } },
        },
        {
          id: 'secret',
          text: 'Ask about the leak',
          next_node_id: 'n3',
          condition: flag('has_badge', true),
        },
      ],
    },
    n2: {
      id: 'n2',
      type: 'character',
      speaker_id: 'camila',
      text: 'See you around.',
      is_end: true,
      effects: { flag_set: { finished_intro: true }, stat_set: { trust: 2 }, story_beat: 'camila_met' },
    },
    n3: {
      id: 'n3',
      type: 'character',
      speaker_id: 'camila',
      text: 'How did you know?',
      is_end: true,
    },
  },
};

describe('dialogue reachability & effect application (SC-505 / SC-506)', () => {
  test('filters available choices and checks BFS reachability by player flags', () => {
    expect(getAvailableChoices(sampleDialogue, 'n1', new Set()).map((c) => c.id)).toEqual(['open']);
    expect(getAvailableChoices(sampleDialogue, 'n1', new Set(['has_badge'])).map((c) => c.id)).toEqual(['open', 'secret']);

    expect(isNodeReachable(sampleDialogue, 'n1', 'n3', new Set())).toBe(false);
    expect(isNodeReachable(sampleDialogue, 'n1', 'n3', new Set(['has_badge']))).toBe(true);
  });

  test('rejects unreachable or missing choices BEFORE mutating state (R11)', async () => {
    const games = new InMemoryGameRepository();
    const flags = new InMemoryGameFlagRepository(games);
    const progress = new InMemoryDialogueProgressRepository(games);
    const world = inMemoryWorld();
    const { gameId } = await games.startGame('p1');

    await expect(
      applyDialogueChoice({ runs: games, flags, progress, world }, { dialogue: sampleDialogue, playerId: 'p1', gameId, revisionId: 'r1', choiceId: 'secret' }),
    ).rejects.toThrow(DialogueChoiceError);

    expect(await flags.getTrueFlags('p1', gameId)).toEqual(new Set());
    expect(await world.clock.get(gameId)).toEqual({ day: 1, timeBlocks: 0 });
    expect(await progress.get('p1', gameId, 'camila_intro')).toBeUndefined();

    expect(() => validateDialogueChoice(sampleDialogue, 'n1', 'nope', new Set())).toThrow(DialogueChoiceError);
  });

  test('applies choice + destination effects, advances world clock, and persists progress cursor', async () => {
    const games = new InMemoryGameRepository();
    const flags = new InMemoryGameFlagRepository(games);
    const progress = new InMemoryDialogueProgressRepository(games);
    const world = inMemoryWorld();
    const { gameId } = await games.startGame('p1');

    const res = await applyDialogueChoice(
      { runs: games, flags, progress, world },
      { dialogue: sampleDialogue, playerId: 'p1', gameId, revisionId: 'r1', choiceId: 'open' },
    );

    expect(res.previousNodeId).toBe('n1');
    expect(res.nextNode.id).toBe('n2');
    expect(res.appliedFlags).toEqual(['met_camila', 'finished_intro']);
    expect(res.statSet).toEqual({ trust: 3 });
    expect(res.storyBeat).toBe('camila_met');
    expect(res.timeBlocksRemaining).toBe(46);
    expect(await flags.getTrueFlags('p1', gameId)).toEqual(new Set(['met_camila', 'finished_intro']));
    expect(await progress.get('p1', gameId, 'camila_intro')).toMatchObject({
      currentNodeId: 'n2',
      revisionId: 'r1',
    });
    expect(await progress.getGameVars('p1', gameId)).toEqual({ state: {}, stats: { trust: 3 }, storyBeat: 'camila_met' });
  });

  test('rejects cursor_mismatch, missing world ports, and unmet target node condition before writes', async () => {
    const games = new InMemoryGameRepository();
    const flags = new InMemoryGameFlagRepository(games);
    const progress = new InMemoryDialogueProgressRepository(games);
    const world = inMemoryWorld();
    const { gameId } = await games.startGame('p1');

    await expect(
      applyDialogueChoice({ runs: games, flags, progress }, { dialogue: sampleDialogue, playerId: 'p1', gameId, revisionId: 'r1', choiceId: 'open' }),
    ).rejects.toMatchObject({ code: 'world_ports_required' });
    expect(await flags.getTrueFlags('p1', gameId)).toEqual(new Set());

    await applyDialogueChoice({ runs: games, flags, progress, world }, { dialogue: sampleDialogue, playerId: 'p1', gameId, revisionId: 'r1', choiceId: 'open' });
    await expect(
      applyDialogueChoice({ runs: games, flags, progress, world }, { dialogue: sampleDialogue, playerId: 'p1', gameId, revisionId: 'r1', choiceId: 'open', currentNodeId: 'n1' }),
    ).rejects.toMatchObject({ code: 'cursor_mismatch' });

    const gatedTarget: DialogueDef = {
      ...sampleDialogue,
      nodes: {
        ...sampleDialogue.nodes,
        n3: { ...sampleDialogue.nodes.n3, condition: flag('impossible', true) },
      },
    };
    expect(isNodeReachable(gatedTarget, 'n1', 'n3', new Set(['has_badge']))).toBe(false);
    await flags.setFlag('p1', gameId, 'has_badge');
    await expect(
      applyDialogueChoice({ runs: games, flags, progress, world }, { dialogue: gatedTarget, playerId: 'p1', gameId, revisionId: 'r2', choiceId: 'secret' }),
    ).rejects.toMatchObject({ code: 'target_condition_unmet' });
  });

  test('mid-effect failure after flag/clock writes leaves committed state unchanged when wrapped in a transaction (SC-506)', async () => {
    const games = new InMemoryGameRepository();
    const flags = new InMemoryGameFlagRepository(games);
    const progress = new InMemoryDialogueProgressRepository(games);
    const world = inMemoryWorld();
    const { gameId } = await games.startGame('p1');

    // Simulate a transaction boundary that snapshots & restores on error, with progress.upsert failing after flag + clock writes.
    const runAtomic = async (fn: (txPorts: Parameters<typeof applyDialogueChoice>[0]) => Promise<unknown>) => {
      const prevFlags = await flags.getTrueFlags('p1', gameId);
      const prevClock = await world.clock.get(gameId);
      const stagedFlags = new InMemoryGameFlagRepository(games);
      for (const f of prevFlags) await stagedFlags.setFlag('p1', gameId, f);
      const stagedWorld = inMemoryWorld();
      await stagedWorld.clock.set(gameId, prevClock);
      const failingProgress = {
        get: progress.get.bind(progress),
        getGameVars: progress.getGameVars.bind(progress),
        upsert: async () => {
          throw new Error('simulated progress write failure');
        },
      };
      return fn({ runs: games, flags: stagedFlags, progress: failingProgress, world: stagedWorld });
    };

    await expect(
      runAtomic((txPorts) =>
        applyDialogueChoice(txPorts, { dialogue: sampleDialogue, playerId: 'p1', gameId, revisionId: 'r1', choiceId: 'open' }),
      ),
    ).rejects.toThrow('simulated progress write failure');

    expect(await flags.getTrueFlags('p1', gameId)).toEqual(new Set());
    expect(await world.clock.get(gameId)).toEqual({ day: 1, timeBlocks: 0 });
    expect(await progress.get('p1', gameId, 'camila_intro')).toBeUndefined();
  });
});

describe('applyDialogueChoice relationship_delta (SC-811)', () => {
  const dlg: DialogueDef = {
    schema_version: DIALOGUE_SCHEMA_VERSION,
    slug: 'rel',
    title: 'Rel',
    start_node_id: 'a',
    nodes: {
      a: { id: 'a', type: 'narrator', text: 't', choices: [{ id: 'go', text: 'go', next_node_id: 'b', effects: { relationship_delta: { camila: { trust: 4 }, thug: { trust: 9 } } } }] },
      b: { id: 'b', type: 'narrator', text: 'e', is_end: true },
    },
  };
  const tierOf = (s: string) => (s === 'camila' ? ('named' as const) : s === 'thug' ? ('mob' as const) : undefined);

  test('applies to named, drops mob, and reports the result', async () => {
    const games = new InMemoryGameRepository();
    const flags = new InMemoryGameFlagRepository(games);
    const progress = new InMemoryDialogueProgressRepository(games);
    const world = inMemoryWorld();
    const { gameId } = await games.startGame('p1');
    const row = (characterId: string, trust: number) => ({ gameId, characterId, trust, familiarity: 0, alignment: 0, tension: 0, debt: 0, visibility: 0, status: 'KNOWN', posture: null, dailyVibe: null, memory: [], flags: {}, lastEncounterDay: null, lastDecayDay: null });
    await world.relationships.put(row('thug', 7));
    await world.relationships.put({ gameId, characterId: 'camila', trust: 1, familiarity: 0, alignment: 0, tension: 0, debt: 0, visibility: 0, status: 'KNOWN', posture: null, dailyVibe: null, memory: [], flags: {}, lastEncounterDay: null, lastDecayDay: null });
    const res = await applyDialogueChoice({ runs: games, flags, progress, world }, { dialogue: dlg, playerId: 'p1', gameId, revisionId: 'r', choiceId: 'go', tierOf });
    expect(res.relationshipDelta).toEqual({ applied: ['camila'], dropped: ['thug'] });
    const byId = new Map((await world.relationships.listForGame(gameId)).map((r) => [r.characterId, r]));
    expect(byId.get('camila')?.trust).toBe(5);
    expect(byId.get('thug')?.trust).toBe(7); // mob row exists but is untouched: dropped by tier, not by missing row
  });

  test('without a tier resolver every authored target is trusted; without world ports it refuses before any write', async () => {
    const games = new InMemoryGameRepository();
    const flags = new InMemoryGameFlagRepository(games);
    const progress = new InMemoryDialogueProgressRepository(games);
    const { gameId } = await games.startGame('p1');
    await expect(applyDialogueChoice({ runs: games, flags, progress }, { dialogue: dlg, playerId: 'p1', gameId, revisionId: 'r', choiceId: 'go' })).rejects.toMatchObject({ code: 'world_ports_required' });
    expect(await progress.get('p1', gameId, 'rel')).toBeUndefined();
    const res = await applyDialogueChoice({ runs: games, flags, progress, world: inMemoryWorld() }, { dialogue: dlg, playerId: 'p1', gameId, revisionId: 'r', choiceId: 'go' });
    expect(res.relationshipDelta).toEqual({ applied: ['camila', 'thug'], dropped: [] });
  });
});

describe('SC-901 gates and effects', () => {
  const ITEM = 'c9000000-0000-4000-8000-000000000009';
  const gated: DialogueDef = {
    schema_version: DIALOGUE_SCHEMA_VERSION, slug: 'gated', title: 'G', start_node_id: 'a',
    requires: [{ state: { act: 'open' } }],
    nodes: {
      a: {
        id: 'a', type: 'narrator', text: 't', effects: { flag_set: { opened: true }, state_set: { last_at: 'NOW' } },
        choices: [
          { id: 'pay', text: 'p', next_node_id: 'b', effects: { grant_credits: { amount: 5, currency: 'credits' }, relationship_delta: { camila: { romance: 5 } } } },
          { id: 'vault', text: 'v', next_node_id: 'b', requires: [{ stats: { dig: { min: 1 } } }], effects: { vault_unlock: ITEM, alignment_change: 'fugitive' } },
        ],
      },
      b: {
        id: 'b', type: 'narrator', text: 'e',
        choices: [{ id: 'kiss', text: 'k', next_node_id: 'a', requires: [{ relationship: { character: 'camila', gate: { meters: { romance: { min: 5 } } } } }] }],
      },
    },
  };
  const opener = (stats: Record<string, number>): DialogueDef => ({
    schema_version: DIALOGUE_SCHEMA_VERSION, slug: 'opener', title: 'O', start_node_id: 'a',
    nodes: {
      a: { id: 'a', type: 'narrator', text: 't', choices: [{ id: 'go', text: 'g', next_node_id: 'b' }] },
      b: { id: 'b', type: 'narrator', text: 'e', is_end: true, effects: { state_set: { act: 'open' }, stat_set: stats } },
    },
  });
  const setup = async (items: string[] = [ITEM]) => {
    const games = new InMemoryGameRepository();
    const paid = new Set<string>();
    const owned = new Set<string>();
    const alignment: string[] = [];
    const ports = {
      runs: games,
      flags: new InMemoryGameFlagRepository(games), progress: new InMemoryDialogueProgressRepository(games), world: inMemoryWorld(),
      rewards: {
        unlockVaultItem: async (_p: string, id: string) => (items.includes(id) ? { id, title: 'Item', isNew: !owned.has(id) && Boolean(owned.add(id)) } : undefined),
        grantCredits: async (_p: string, key: string) => !paid.has(key) && Boolean(paid.add(key)),
        setAlignment: async (_p: string, a: string) => void alignment.push(a),
      },
    };
    const { gameId } = await games.startGame('p1');
    const choose = (dialogue: DialogueDef, choiceId: string, over: object = {}, input: object = {}) =>
      applyDialogueChoice({ ...ports, ...over }, { dialogue, playerId: 'p1', gameId, revisionId: 'r', choiceId, ...input });
    return { ports, gameId, choose, alignment, paid };
  };

  test('root gates block the first choice until another dialogue sets the game-wide state', async () => {
    const { choose, ports, gameId } = await setup();
    await expect(choose(gated, 'pay')).rejects.toMatchObject({ code: 'dialogue_unavailable' });
    await choose(opener({}), 'go');
    const res = await choose(gated, 'pay');
    expect(res.appliedFlags).toContain('opened'); // opening node's effects
    expect(res.stateSet.last_at).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(res.grantedCredits).toEqual([{ amount: 5, currency: 'credits' }]);
    expect(res.availableChoices.map((c) => c.id)).toEqual(['kiss']); // sees the romance this very choice added
    expect((await ports.progress.getGameVars('p1', gameId)).state).toMatchObject({ act: 'open' });
  });

  test('stat gate opens the vault choice; a claimed grant is not paid or reported twice', async () => {
    const { choose, alignment } = await setup();
    await expect(choose(opener({}), 'go').then(() => choose(gated, 'vault'))).rejects.toMatchObject({ code: 'choice_condition_unmet' });
    const second = await setup();
    await second.choose(opener({ dig: 1 }), 'go');
    expect(await second.choose(gated, 'vault')).toMatchObject({ unlockedVaultItems: [{ id: ITEM, title: 'Item' }], alignmentChange: 'fugitive' });
    expect(second.alignment).toEqual(['fugitive']);
    expect(alignment).toEqual([]);

    const third = await setup();
    await third.choose(opener({}), 'go');
    third.paid.add(JSON.stringify(['gated', 'choice', 'a', 'pay']));
    expect((await third.choose(gated, 'pay')).grantedCredits).toBeUndefined();
  });

  test('reports every reward of a transition, and a vault item only when it is new', async () => {
    const { choose } = await setup();
    const pay = (amount: number, currency: 'credits' | 'gold_credits') => ({ grant_credits: { amount, currency }, vault_unlock: ITEM });
    const rich: DialogueDef = {
      schema_version: DIALOGUE_SCHEMA_VERSION, slug: 'rich', title: 'R', start_node_id: 'a',
      nodes: {
        a: { id: 'a', type: 'narrator', text: 't', choices: [{ id: 'go', text: 'g', next_node_id: 'b', effects: pay(5, 'credits') }] },
        b: { id: 'b', type: 'narrator', text: 'e', is_end: true, effects: pay(7, 'gold_credits') },
      },
    };
    const res = await choose(rich, 'go');
    expect(res.grantedCredits).toEqual([{ amount: 5, currency: 'credits' }, { amount: 7, currency: 'gold_credits' }]);
    expect(res.unlockedVaultItems).toEqual([{ id: ITEM, title: 'Item' }]);
    expect((await choose(rich, 'go', {}, { restart: true })).unlockedVaultItems).toBeUndefined();
  });

  test('ids containing the separator do not share a claim', async () => {
    const { choose } = await setup();
    const grant = (amount: number) => ({ grant_credits: { amount, currency: 'credits' as const } });
    const tricky: DialogueDef = {
      schema_version: DIALOGUE_SCHEMA_VERSION, slug: 'tricky', title: 'T', start_node_id: 'a:b',
      nodes: {
        'a:b': { id: 'a:b', type: 'narrator', text: 't', choices: [{ id: 'c', text: 'g', next_node_id: 'a', effects: grant(1) }] },
        a: { id: 'a', type: 'narrator', text: 't', choices: [{ id: 'b:c', text: 'g', next_node_id: 'end', effects: grant(2) }] },
        end: { id: 'end', type: 'narrator', text: 'e', is_end: true },
      },
    };
    expect((await choose(tricky, 'c')).grantedCredits).toHaveLength(1);
    expect((await choose(tricky, 'b:c')).grantedCredits).toHaveLength(1);
  });

  test('a finished dialogue starts over if its root gates still allow it; a new revision also starts over', async () => {
    const { choose, ports, gameId } = await setup();
    const repeatable = opener({ dig: 1 });
    await choose(repeatable, 'go');
    await expect(choose(repeatable, 'go')).rejects.toMatchObject({ code: 'choice_not_on_node' }); // a double click
    expect((await choose(repeatable, 'go', {}, { restart: true })).previousNodeId).toBe('a');

    const once: DialogueDef = { ...repeatable, slug: 'once', condition: { type: 'not', expr: flag('done', true) } };
    await choose(once, 'go');
    await ports.flags.setFlag('p1', gameId, 'done');
    await expect(choose(once, 'go', {}, { restart: true })).rejects.toMatchObject({ code: 'dialogue_unavailable' });

    await choose(gated, 'pay'); // part-way: at b
    const next = { ...ports, dialogue: gated, playerId: 'p1', gameId };
    await expect(applyDialogueChoice(ports, { ...next, revisionId: 'r', choiceId: 'pay', restart: true })).rejects.toMatchObject({ code: 'choice_not_on_node' });
    expect((await applyDialogueChoice(ports, { ...next, revisionId: 'r2', choiceId: 'pay' })).previousNodeId).toBe('a');
  });

  test('refuses a missing vault item and missing reward ports', async () => {
    const { choose, ports, gameId } = await setup([]);
    await choose(opener({ dig: 1 }), 'go');
    await expect(choose(gated, 'vault', { rewards: undefined })).rejects.toMatchObject({ code: 'world_ports_required' });
    await expect(choose(gated, 'vault')).rejects.toMatchObject({ code: 'vault_item_missing' });
    expect(await ports.progress.get('p1', gameId, 'gated')).toBeUndefined();
  });
});

describe('applyDialogueChoice __proto__ slug', () => {
  test('a __proto__ delta target never pollutes Object.prototype', async () => {
    const delta = JSON.parse('{"__proto__":{"trust":9}}');
    const dlg: DialogueDef = {
      schema_version: DIALOGUE_SCHEMA_VERSION,
      slug: 'proto',
      title: 'P',
      start_node_id: 'a',
      nodes: {
        a: { id: 'a', type: 'narrator', text: 't', choices: [{ id: 'go', text: 'go', next_node_id: 'b', effects: { relationship_delta: delta } }] },
        b: { id: 'b', type: 'narrator', text: 'e', is_end: true },
      },
    };
    const games = new InMemoryGameRepository();
    const { gameId } = await games.startGame('p1');
    const res = await applyDialogueChoice(
      { runs: games, flags: new InMemoryGameFlagRepository(games), progress: new InMemoryDialogueProgressRepository(games), world: inMemoryWorld() },
      { dialogue: dlg, playerId: 'p1', gameId, revisionId: 'r', choiceId: 'go', tierOf: () => 'named' },
    );
    expect(({} as Record<string, unknown>).trust).toBeUndefined();
    expect(res.relationshipDelta).toEqual({ applied: ['__proto__'], dropped: [] });
  });
});
