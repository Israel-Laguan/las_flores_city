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
      applyDialogueChoice({ flags, progress, world }, { dialogue: sampleDialogue, playerId: 'p1', gameId, revisionId: 'r1', choiceId: 'secret' }),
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
      { flags, progress, world },
      { dialogue: sampleDialogue, playerId: 'p1', gameId, revisionId: 'r1', choiceId: 'open' },
    );

    expect(res.previousNodeId).toBe('n1');
    expect(res.nextNode.id).toBe('n2');
    expect(res.appliedFlags).toEqual(['met_camila', 'finished_intro']);
    expect(res.statSet).toEqual({ trust: 3 });
    expect(res.storyBeat).toBe('camila_met');
    expect(res.tickResult?.clock).toEqual({ day: 1, timeBlocks: 2 });
    expect(await flags.getTrueFlags('p1', gameId)).toEqual(new Set(['met_camila', 'finished_intro']));
    expect(await progress.get('p1', gameId, 'camila_intro')).toMatchObject({
      currentNodeId: 'n2',
      revisionId: 'r1',
      stats: { trust: 3 },
      storyBeat: 'camila_met',
    });
  });

  test('rejects cursor_mismatch, missing world ports, and unmet target node condition before writes', async () => {
    const games = new InMemoryGameRepository();
    const flags = new InMemoryGameFlagRepository(games);
    const progress = new InMemoryDialogueProgressRepository(games);
    const world = inMemoryWorld();
    const { gameId } = await games.startGame('p1');

    await expect(
      applyDialogueChoice({ flags, progress }, { dialogue: sampleDialogue, playerId: 'p1', gameId, revisionId: 'r1', choiceId: 'open' }),
    ).rejects.toMatchObject({ code: 'world_ports_required' });
    expect(await flags.getTrueFlags('p1', gameId)).toEqual(new Set());

    await applyDialogueChoice({ flags, progress, world }, { dialogue: sampleDialogue, playerId: 'p1', gameId, revisionId: 'r1', choiceId: 'open' });
    await expect(
      applyDialogueChoice({ flags, progress, world }, { dialogue: sampleDialogue, playerId: 'p1', gameId, revisionId: 'r1', choiceId: 'open', currentNodeId: 'n1' }),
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
      applyDialogueChoice({ flags, progress, world }, { dialogue: gatedTarget, playerId: 'p1', gameId, revisionId: 'r2', choiceId: 'secret' }),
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
        upsert: async () => {
          throw new Error('simulated progress write failure');
        },
      };
      return fn({ flags: stagedFlags, progress: failingProgress, world: stagedWorld });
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
    const res = await applyDialogueChoice({ flags, progress, world }, { dialogue: dlg, playerId: 'p1', gameId, revisionId: 'r', choiceId: 'go', tierOf });
    expect(res.relationshipDelta).toEqual({ applied: ['camila'], dropped: ['thug'] });
    const byId = new Map((await world.relationships.listForGame(gameId)).map((r) => [r.characterId, r]));
    expect(byId.get('camila')?.trust).toBe(5);
    expect(byId.get('thug')?.trust).toBe(7); // mob row exists but is untouched: dropped by tier, not by missing row
  });

  test('refuses (before any write) when world ports or tierOf are missing', async () => {
    const games = new InMemoryGameRepository();
    const flags = new InMemoryGameFlagRepository(games);
    const progress = new InMemoryDialogueProgressRepository(games);
    const { gameId } = await games.startGame('p1');
    await expect(applyDialogueChoice({ flags, progress, world: inMemoryWorld() }, { dialogue: dlg, playerId: 'p1', gameId, revisionId: 'r', choiceId: 'go' })).rejects.toMatchObject({ code: 'world_ports_required' });
    await expect(applyDialogueChoice({ flags, progress }, { dialogue: dlg, playerId: 'p1', gameId, revisionId: 'r', choiceId: 'go', tierOf })).rejects.toMatchObject({ code: 'world_ports_required' });
    expect(await progress.get('p1', gameId, 'rel')).toBeUndefined();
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
      { flags: new InMemoryGameFlagRepository(games), progress: new InMemoryDialogueProgressRepository(games), world: inMemoryWorld() },
      { dialogue: dlg, playerId: 'p1', gameId, revisionId: 'r', choiceId: 'go', tierOf: () => 'named' },
    );
    expect(({} as Record<string, unknown>).trust).toBeUndefined();
    expect(res.relationshipDelta).toEqual({ applied: [], dropped: ['__proto__'] });
  });
});
