// The flags that end a run are listed by hand (api/runtime/src/state/run-endings.ts), so check them against the content.
import path from 'node:path';
import { beforeAll, describe, expect, test } from '@jest/globals';
import { RUN_ENDING_FLAGS, applyDialogueChoice, InMemoryDialogueProgressRepository, InMemoryGameFlagRepository, InMemoryGameRepository } from '@las-flores/api-runtime';
import { loadRuntimeContent, type RuntimeContent } from '../../src/content/runtimeContent.js';

describe('run endings', () => {
  let content: RuntimeContent;
  beforeAll(async () => { content = await loadRuntimeContent(path.resolve(process.cwd(), '../content')); });

  test.each(Object.entries(RUN_ENDING_FLAGS))('%s is set only by an end node spoken by its heroine', (flag, ending) => {
    expect(content.characterSlugs.has(ending.heroine)).toBe(true);
    const setters = content.dialogues.flatMap((d) => Object.values(d.nodes).flatMap((n) => [
      ...(n.effects?.flag_set?.[flag] ? [{ speaker: n.speaker_id, end: n.is_end }] : []),
      ...(n.choices ?? []).filter((c) => c.effects?.flag_set?.[flag]).map(() => ({ speaker: 'a choice', end: false })),
    ]));
    expect(setters).toEqual([{ speaker: ending.heroine, end: true }]);
  });

  test('no minor can be a romance ending', () => {
    for (const e of Object.values(RUN_ENDING_FLAGS)) expect(e.heroine).not.toBe('peter_van_der_meer_jr');
    expect(Object.keys(RUN_ENDING_FLAGS).filter((f) => f.startsWith('pjr_'))).toEqual([]);
  });

  test('playing the shipped lover ending ends the run: no more choices, and only then can it be completed', async () => {
    const runs = new InMemoryGameRepository();
    const flags = new InMemoryGameFlagRepository(runs);
    const progress = new InMemoryDialogueProgressRepository(runs);
    const { gameId } = await runs.startGame('p');
    for (const f of ['camila_santander_spree_done', 'camila_romanced']) await flags.setFlag('p', gameId, f);
    const dialogue = content.dialogues.find((d) => d.slug === 'camila_santander_endings')!;
    const rewards = { unlockVaultItem: async (_p: string, id: string) => ({ id, title: id, isNew: true }), grantCredits: async () => true, setAlignment: async () => undefined };
    const choose = (choiceId: string) => applyDialogueChoice({ runs, flags, progress, rewards }, { dialogue, playerId: 'p', gameId, revisionId: 'r', choiceId });

    expect((await choose('trigger_lover')).runEnding).toBeUndefined();
    await expect(runs.completeRun('p', gameId, true)).rejects.toMatchObject({ code: 'ending_not_reached' });
    expect((await choose('lover_comfort')).runEnding).toEqual(RUN_ENDING_FLAGS.camila_santander_ending_lover);
    await expect(choose('lover_comfort')).rejects.toMatchObject({ code: 'run_ending_reached' });
    expect(await runs.completeRun('p', gameId, true)).toMatchObject({ status: 'completed', canon: true });
  });
});
