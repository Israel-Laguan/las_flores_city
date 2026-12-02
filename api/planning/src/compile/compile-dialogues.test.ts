import { describe, expect, test } from '@jest/globals';
import { DIALOGUE_SCHEMA_VERSION, flag, type DialogueDef } from '@las-flores/api-contracts';
import { InMemoryDialogueRepository } from '../canon/dialogue-repository.js';
import { InMemoryContentLookup } from './content-lookup.js';
import { DIALOGUE_COMPILE_ISSUE_CODES, compileDialogues } from './compile-dialogues.js';

const sample = (slug = 'camila_intro', speaker = 'camila'): DialogueDef => ({
  schema_version: DIALOGUE_SCHEMA_VERSION,
  slug,
  title: 'Camila Intro',
  start_node_id: 'n1',
  nodes: {
    n1: {
      id: 'n1',
      type: 'character',
      speaker_id: speaker,
      text: 'Hey.',
      choices: [{ id: 'c1', text: 'Hi', next_node_id: 'n2', condition: flag('met_camila', true) }],
    },
    n2: {
      id: 'n2',
      type: 'character',
      speaker_id: speaker,
      text: 'Bye.',
      is_end: true,
      effects: { flag_set: { talked_camila: true } },
    },
  },
});

describe('compileDialogues (SC-407)', () => {
  test('compiles active dialogues deterministically and extracts flags', async () => {
    const dialogues = new InMemoryDialogueRepository();
    await dialogues.create(sample('camila_intro', 'camila'));
    const content = new InMemoryContentLookup({ characters: ['camila'] });

    const r1 = await compileDialogues({ dialogues, content, now: () => new Date('2026-01-01T00:00:00Z') });
    const r2 = await compileDialogues({ dialogues, content, now: () => new Date('2026-02-01T00:00:00Z') });

    expect(r1.ok).toBe(true);
    expect(r1.records).toHaveLength(1);
    expect(r1.records[0].artifact.artifact_type).toBe('dialogue');
    expect(r1.records[0].artifact.name).toBe('camila_intro');
    expect(r1.records[0].artifact.artifact_id).toBe(r2.records[0].artifact.artifact_id);
    expect(JSON.parse(r1.records[0].payload).flags).toEqual(['met_camila', 'talked_camila']);
  });

  test('fails all-or-nothing when a speaker is missing or dialogue is retired/missing', async () => {
    const dialogues = new InMemoryDialogueRepository();
    await dialogues.create(sample('good_dlg', 'camila'));
    await dialogues.create(sample('bad_dlg', 'ghost'));
    const content = new InMemoryContentLookup({ characters: ['camila'] });

    const res = await compileDialogues({ dialogues, content });
    expect(res.ok).toBe(false);
    expect(res.records).toEqual([]);
    expect(res.issues.map((i) => i.code)).toContain(DIALOGUE_COMPILE_ISSUE_CODES.COMPILE_DIALOGUE_SPEAKER_MISSING);

    await dialogues.retire('good_dlg');
    const retiredRes = await compileDialogues({ dialogues, content }, { slugs: ['good_dlg', 'missing_dlg'] });
    expect(retiredRes.ok).toBe(false);
    expect(retiredRes.issues.map((i) => i.code)).toEqual([
      DIALOGUE_COMPILE_ISSUE_CODES.COMPILE_DIALOGUE_RETIRED,
      DIALOGUE_COMPILE_ISSUE_CODES.COMPILE_DIALOGUE_NOT_FOUND,
    ]);
  });
});
