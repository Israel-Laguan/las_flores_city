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

    const reordered: DialogueDef = {
      title: def.title,
      start_node_id: def.start_node_id,
      slug: def.slug,
      schema_version: def.schema_version,
      nodes: { n2: def.nodes.n2, n1: def.nodes.n1 },
    };
    expect(JSON.stringify(dialogueDefToJSON(def))).toBe(JSON.stringify(dialogueDefToJSON(reordered)));
  });

  test('rejects missing start node, dangling choice target, and duplicate choice ids', () => {
    const missingStart = baseDialogue();
    missingStart.start_node_id = 'nope';
    expect(validateDialogueDef(missingStart).issues.map((i) => i.code)).toContain(
      DIALOGUE_ISSUE_CODES.DIALOGUE_START_NODE_MISSING,
    );

    const protoTarget = baseDialogue();
    protoTarget.start_node_id = 'toString';
    protoTarget.nodes.n1.choices![0].next_node_id = 'constructor';
    const protoCodes = validateDialogueDef(protoTarget).issues.map((i) => i.code);
    expect(protoCodes).toContain(DIALOGUE_ISSUE_CODES.DIALOGUE_START_NODE_MISSING);
    expect(protoCodes).toContain(DIALOGUE_ISSUE_CODES.DIALOGUE_CHOICE_TARGET_MISSING);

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

  test('rejects invalid flag slug in effects and malformed conditions', () => {
    const bad = baseDialogue();
    bad.nodes.n2.effects = { flag_set: { 'bad flag!': true } };
    expect(validateDialogueDef(bad).issues.map((i) => i.code)).toContain(
      DIALOGUE_ISSUE_CODES.DIALOGUE_FLAG_INVALID,
    );

    const badCond = baseDialogue();
    (badCond.nodes.n1.choices![0] as unknown as Record<string, unknown>).condition = { kind: 'bogus' };
    expect(validateDialogueDef(badCond).issues.map((i) => i.code)).toContain(
      DIALOGUE_ISSUE_CODES.DIALOGUE_CONDITION_INVALID,
    );
  });

  test('rejects unknown fields and preserves own __proto__ node during parsing', () => {
    const withUnknown = { ...baseDialogue(), extra_field: 123 };
    expect(validateDialogueDef(withUnknown).issues.map((i) => i.code)).toContain(
      DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_UNKNOWN,
    );

    const rawWithProto = JSON.parse(
      '{"schema_version":1,"slug":"proto_dlg","title":"Proto","start_node_id":"__proto__","nodes":{"__proto__":{"id":"__proto__","type":"narrator","text":"Safe","is_end":true}}}',
    );
    const parsed = dialogueDefFromJSON(rawWithProto);
    expect(Object.hasOwn(parsed.nodes, '__proto__')).toBe(true);
    expect(parsed.nodes['__proto__'].text).toBe('Safe');
  });
});

describe('effects.relationship_delta (SC-811)', () => {
  const withDelta = (delta: unknown) => {
    const def = baseDialogue();
    (def.nodes.n2 as { effects: unknown }).effects = { relationship_delta: delta };
    return validateDialogueDef(def);
  };
  test('accepts known axes and round-trips canonically', () => {
    const def = baseDialogue();
    def.nodes.n2.effects = { relationship_delta: { camila: { trust: 5, tension: -2 } } };
    expect(validateDialogueDef(def).valid).toBe(true);
    expect(dialogueDefFromJSON(dialogueDefToJSON(def))).toEqual(def);
    def.nodes.n2.effects = { relationship_delta: { camila: { trust: 5, tension: -2 } } };
    expect(JSON.stringify(dialogueDefToJSON(def))).toContain('"relationship_delta":{"camila":{"tension":-2,"trust":5}}');
  });
  test.each([
    ['DIALOGUE_FIELD_UNKNOWN', { camila: { luck: 1 } }],
    ['DIALOGUE_FIELD_TYPE', { camila: { trust: 0.5 } }],
    ['DIALOGUE_FIELD_TYPE', { camila: { trust: 'lots' } }],
    ['DIALOGUE_FIELD_TYPE', { camila: { familiarity: 500 } }],
    ['DIALOGUE_SLUG_INVALID', { 'bad slug': { trust: 1 } }],
    ['DIALOGUE_FIELD_TYPE', 'camila'],
  ])('%s %j', (code, delta) => expect(withDelta(delta).issues.map((i) => i.code)).toContain(code));
});
