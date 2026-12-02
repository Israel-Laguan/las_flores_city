import { describe, expect, test } from '@jest/globals';
import { flag } from '../condition/expression.js';
import {
  DIALOGUE_ISSUE_CODES,
  DIALOGUE_SCHEMA_VERSION,
  InvalidDialogueDefError,
  dialogueDefFromJSON,
  dialogueDefToJSON,
  extractDialogueFlags,
  validateDialogueDef,
  type DialogueDef,
} from './dialogue-def.js';

const baseDialogue = (): DialogueDef => ({
  schema_version: DIALOGUE_SCHEMA_VERSION,
  slug: 'camila_intro',
  title: 'Camila Intro',
  start_node_id: 'n1',
  nodes: {
    n1: {
      id: 'n1',
      type: 'character',
      speaker_id: 'camila',
      text: 'Hello there.',
      choices: [
        {
          id: 'c1',
          text: 'Ask about the lab',
          next_node_id: 'n2',
          condition: flag('met_camila', true),
          time_block_cost: 1,
          effects: { flag_set: { asked_lab: true } },
        },
      ],
    },
    n2: {
      id: 'n2',
      type: 'character',
      speaker_id: 'camila',
      text: 'It is a long story.',
      is_end: true,
      effects: { flag_set: { lab_unlocked: true }, stat_set: { trust: 2 } },
    },
  },
});

describe('DialogueDef contract (SC-407)', () => {
  test('valid dialogue validates cleanly and round-trips through canonical JSON', () => {
    const def = baseDialogue();
    expect(validateDialogueDef(def)).toEqual({ valid: true, issues: [] });
    const parsed = dialogueDefFromJSON(dialogueDefToJSON(def));
    expect(parsed).toEqual(def);
    expect(extractDialogueFlags(def)).toEqual(['asked_lab', 'lab_unlocked', 'met_camila']);
  });

  test('rejects missing start node, dangling choice target, and duplicate choice ids', () => {
    const missingStart = baseDialogue();
    missingStart.start_node_id = 'nope';
    expect(validateDialogueDef(missingStart).issues.map((i) => i.code)).toContain(
      DIALOGUE_ISSUE_CODES.DIALOGUE_START_NODE_MISSING,
    );

    const dangling = baseDialogue();
    dangling.nodes.n1.choices![0].next_node_id = 'missing_node';
    expect(validateDialogueDef(dangling).issues.map((i) => i.code)).toContain(
      DIALOGUE_ISSUE_CODES.DIALOGUE_CHOICE_TARGET_MISSING,
    );

    const dup = baseDialogue();
    dup.nodes.n1.choices!.push({ id: 'c1', text: 'Dup', next_node_id: 'n2' });
    expect(validateDialogueDef(dup).issues.map((i) => i.code)).toContain(
      DIALOGUE_ISSUE_CODES.DIALOGUE_CHOICE_DUPLICATE_ID,
    );
    expect(() => dialogueDefFromJSON(dup)).toThrow(InvalidDialogueDefError);
  });

  test('rejects invalid flag slug in condition or effects', () => {
    const bad = baseDialogue();
    bad.nodes.n2.effects = { flag_set: { 'bad flag!': true } };
    expect(validateDialogueDef(bad).issues.map((i) => i.code)).toContain(
      DIALOGUE_ISSUE_CODES.DIALOGUE_FLAG_INVALID,
    );
  });
});
