import { describe, expect, test } from '@jest/globals';
import { DIALOGUE_SCHEMA_VERSION, type DialogueDef } from '@las-flores/api-contracts';
import { applyDialogueChoice } from '../resolve/dialogue.js';
import { InMemoryDialogueProgressRepository, InMemoryGameFlagRepository, InMemoryGameRepository } from '../state/in-memory.js';
import { inMemoryWorld } from './in-memory.js';
import { LAST_RUN_DAY, endIfLastDayIsOver, sleepInRun } from './run-clock.js';
import { remainingBlocks, spendTime } from './tick.js';

const end = (id: string, flag_set?: Record<string, boolean>) => ({ id, type: 'narrator' as const, text: id, is_end: true, ...(flag_set ? { effects: { flag_set } } : {}) });
const dialogue: DialogueDef = {
  schema_version: DIALOGUE_SCHEMA_VERSION, slug: 'd', title: 'd', start_node_id: 'a',
  nodes: {
    a: { id: 'a', type: 'narrator', text: 'a', choices: [
      { id: 'talk', text: 'talk', next_node_id: 'b', time_block_cost: 2 },
      { id: 'love', text: 'love', next_node_id: 'c', time_block_cost: 2 },
      { id: 'free', text: 'free', next_node_id: 'b' },
    ] },
    b: end('b', { talked: true }),
    c: end('c', { camila_santander_ending_lover: true }),
  },
};

async function runAt(day: number, timeBlocks: number) {
  const runs = new InMemoryGameRepository();
  const flags = new InMemoryGameFlagRepository(runs);
  const progress = new InMemoryDialogueProgressRepository(runs);
  const world = inMemoryWorld();
  const { gameId } = await runs.startGame('p');
  await world.clock.set(gameId, { day, timeBlocks });
  const choose = (choiceId: string, lastDay?: number) =>
    applyDialogueChoice({ runs, flags, progress, world }, { dialogue, playerId: 'p', gameId, revisionId: 'r', choiceId, lastDay });
  return { runs, flags, progress, world, gameId, choose, run: () => runs.getGame('p', gameId) };
}

describe('time inside a day', () => {
  test('the last block can be spent, the next one is refused, and the day never changes', async () => {
    const { world, gameId } = await runAt(3, 46);
    expect(await spendTime(world, gameId, 3)).toBeUndefined();
    expect(await world.clock.get(gameId)).toEqual({ day: 3, timeBlocks: 46 });
    expect(await spendTime(world, gameId, 2)).toEqual({ day: 3, timeBlocks: 48 });
    expect(remainingBlocks(await world.clock.get(gameId))).toBe(0);
    expect(await spendTime(world, gameId, 1)).toBeUndefined();
    await expect(spendTime(world, gameId, -1)).rejects.toThrow(RangeError);
  });

  test('a choice that costs more than is left writes nothing', async () => {
    const r = await runAt(3, 47);
    await expect(r.choose('talk')).rejects.toMatchObject({ code: 'insufficient_time_blocks' });
    expect(await r.flags.getTrueFlags('p', r.gameId)).toEqual(new Set());
    expect(await r.progress.get('p', r.gameId, 'd')).toBeUndefined();
    expect(await r.world.clock.get(r.gameId)).toEqual({ day: 3, timeBlocks: 47 });
  });

  test('sleeping on an exhausted day starts exactly the next one', async () => {
    const r = await runAt(3, 48);
    expect(await sleepInRun(r, 'p', r.gameId, LAST_RUN_DAY)).toEqual({ clock: { day: 4, timeBlocks: 0 }, runEnded: false });
  });
});

describe('the last day', () => {
  test('sleep ends the run and nothing of the next day happens', async () => {
    const r = await runAt(LAST_RUN_DAY, 10);
    await r.world.commitments.add({ gameId: r.gameId, commitmentId: 'k', characterId: 'c', deadlineDay: LAST_RUN_DAY, sceneId: null, status: 'PENDING', onMissEffects: [] });
    expect(await sleepInRun(r, 'p', r.gameId, LAST_RUN_DAY)).toEqual({ clock: { day: LAST_RUN_DAY, timeBlocks: 48 }, runEnded: true });
    expect(await r.run()).toMatchObject({ status: 'completed', canon: false, ending: { heroine: null, kind: 'time_limit' } });
    expect((await r.world.commitments.listPending(r.gameId)).map((c) => c.commitmentId)).toEqual(['k']);
  });

  test('a choice that takes the last block finishes first, then ends the run', async () => {
    const r = await runAt(LAST_RUN_DAY, 46);
    expect(await r.choose('talk', LAST_RUN_DAY)).toMatchObject({ runEnded: true, timeBlocksRemaining: 0, appliedFlags: ['talked'] });
    expect((await r.run())?.ending?.kind).toBe('time_limit');
    await expect(r.choose('talk', LAST_RUN_DAY)).rejects.toMatchObject({ code: 'run_ended' });
  });

  test('a romance on the same action wins and still gets its canon choice', async () => {
    const r = await runAt(LAST_RUN_DAY, 46);
    const res = await r.choose('love', LAST_RUN_DAY);
    expect(res.runEnding).toMatchObject({ heroine: 'camila_santander', kind: 'romance' });
    expect(res.runEnded).toBeUndefined();
    expect(await r.runs.completeRun('p', r.gameId, true)).toMatchObject({ canon: true });
  });

  test('time left, a free choice, an earlier day or no limit end nothing', async () => {
    const left = await runAt(LAST_RUN_DAY, 40);
    expect((await left.choose('talk', LAST_RUN_DAY)).runEnded).toBeUndefined();
    const free = await runAt(LAST_RUN_DAY, 40);
    expect((await free.choose('free', LAST_RUN_DAY)).runEnded).toBeUndefined();
    const early = await runAt(LAST_RUN_DAY - 1, 48);
    expect(await endIfLastDayIsOver(early.runs, early.world.clock, 'p', early.gameId, LAST_RUN_DAY)).toBe(false);
    const off = await runAt(LAST_RUN_DAY, 46);
    expect((await off.choose('talk')).runEnded).toBeUndefined();
    expect((await sleepInRun(off, 'p', off.gameId)).clock).toEqual({ day: LAST_RUN_DAY + 1, timeBlocks: 0 });
  });

  test('a run already past the last day ends at its next sleep', async () => {
    const r = await runAt(LAST_RUN_DAY + 12, 5);
    expect((await sleepInRun(r, 'p', r.gameId, LAST_RUN_DAY)).runEnded).toBe(true);
  });
});
