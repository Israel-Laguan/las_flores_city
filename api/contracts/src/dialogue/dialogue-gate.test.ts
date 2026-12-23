import { describe, expect, test } from '@jest/globals';
import { flag } from '../condition/expression.js';
import type { RelationshipSnapshot } from '../gate/relationship-gate.js';
import { dialogueDefFromJSON, dialogueDefToJSON, extractDialogueCharacterRefs, extractDialogueFlags, validateDialogueDef, type DialogueDef } from './dialogue-def.js';
import { EMPTY_GATE_CONTEXT, isOpen, type DialogueGate, type DialogueGateContext } from './dialogue-gate.js';

const rel = (o: Partial<RelationshipSnapshot> = {}): RelationshipSnapshot => ({
  trust: 0, familiarity: 0, alignment: 0, tension: 0, debt: 0, visibility: 0, status: 'STRANGER', posture: null, ...o,
});
const ctx = (o: Partial<DialogueGateContext>): DialogueGateContext => ({ ...EMPTY_GATE_CONTEXT, ...o });
const requires = (g: DialogueGate, c: DialogueGateContext) => isOpen({ requires: [g] }, new Set(), c);
const hides = (g: DialogueGate, c: DialogueGateContext) => !isOpen({ hidden_if: [g] }, new Set(), c);

describe('dialogue gates (SC-901)', () => {
  test('state needs an exact value; stats count a missing key as 0', () => {
    expect(requires({ state: { sofia: 'romanced' } }, ctx({ state: { sofia: 'romanced' } }))).toBe(true);
    expect(requires({ state: { sofia: 'romanced' } }, EMPTY_GATE_CONTEXT)).toBe(false);
    expect(requires({ stats: { dig: { min: 1 } } }, EMPTY_GATE_CONTEXT)).toBe(false);
    expect(requires({ stats: { dig: { max: 1 } } }, EMPTY_GATE_CONTEXT)).toBe(true);
    expect(requires({ stats: { dig: { min: 1 } } }, ctx({ stats: { dig: 1 } }))).toBe(true);
  });

  test('without a relationship neither requires nor hidden_if matches, unless assume_stranger', () => {
    const lowTrust = (assume_stranger?: boolean): DialogueGate => ({ relationship: { character: 'camila', gate: { axes: { trust: { max: 19 } } }, assume_stranger } });
    expect(requires(lowTrust(), EMPTY_GATE_CONTEXT)).toBe(false);
    expect(hides(lowTrust(), EMPTY_GATE_CONTEXT)).toBe(false);
    expect(requires(lowTrust(true), EMPTY_GATE_CONTEXT)).toBe(true);
    expect(requires(lowTrust(), ctx({ relationships: new Map([['camila', rel()]]) }))).toBe(true);
  });

  test('reads meters and relationship flags', () => {
    const relationships = new Map([['layla', rel({ meters: { romance: 5 }, flags: { girlfriend: true } })]]);
    const gate = (g: object): DialogueGate => ({ relationship: { character: 'layla', gate: g } });
    expect(requires(gate({ meters: { romance: { min: 5 } } }), ctx({ relationships }))).toBe(true);
    expect(requires(gate({ meters: { friendship: { min: 1 } } }), ctx({ relationships }))).toBe(false);
    expect(hides(gate({ flags: { girlfriend: true } }), ctx({ relationships }))).toBe(true);
    expect(hides(gate({ flags: { ex: true } }), ctx({ relationships }))).toBe(false);
  });

  test('requires needs every gate, hidden_if any one', () => {
    const a: DialogueGate = { state: { a: '1' } };
    const b: DialogueGate = { state: { b: '1' } };
    const onlyA = ctx({ state: { a: '1' } });
    expect(isOpen({ requires: [a, b] }, new Set(), onlyA)).toBe(false);
    expect(isOpen({ hidden_if: [a, b] }, new Set(), onlyA)).toBe(false);
  });
});

const full = (): DialogueDef => ({
  schema_version: 1, slug: 'd', title: 'D', start_node_id: 'a',
  condition: flag('intro_done', true),
  requires: [{ relationship: { character: 'camila', gate: { status: ['ROMANTIC'] } } }],
  hidden_if: [{ state: { act: 'done' } }],
  nodes: {
    a: {
      id: 'a', type: 'character', speaker_id: 'camila', text: 'Hi',
      visual: { expression: 'happy', mood: 'night', position: 'left', transition: 'fade', cinematic: true },
      choices: [{
        id: 'c', text: 'go', next_node_id: 'b', requires: [{ stats: { dig: { min: 1 } } }],
        effects: {
          relationship_delta: { camila: { trust: 1, romance: 5 } },
          relationship_set: { layla: { status: 'ROMANTIC', flags: { girlfriend: true }, memory: { lounge: 1 } } },
          vault_unlock: 'c9000000-0000-4000-8000-000000000009', alignment_change: 'loyalist', grant_credits: { amount: 5, currency: 'credits' },
        },
      }],
    },
    b: { id: 'b', type: 'narrator', text: 'End', is_end: true },
  },
});

describe('extended DialogueDef (SC-901)', () => {
  test('is valid, round-trips, and exposes root flags and every character', () => {
    expect(validateDialogueDef(full())).toEqual({ valid: true, issues: [] });
    const json = dialogueDefToJSON(full());
    expect(dialogueDefFromJSON(JSON.parse(JSON.stringify(json)))).toEqual(full());
    expect(Object.keys(json)).toEqual([...Object.keys(json)].sort());
    expect(extractDialogueFlags(full())).toEqual(['intro_done']);
    expect(new Set(extractDialogueCharacterRefs(full()).map((r) => r.slug))).toEqual(new Set(['camila', 'layla']));
  });

  test.each<[string, (d: any) => void]>([
    ['empty gate', (d) => { d.hidden_if = [{}]; }],
    ['gate list not an array', (d) => { d.requires = {}; }],
    ['unknown gate field', (d) => { d.requires = [{ mood: 'x' }]; }],
    ['empty bound', (d) => { d.requires = [{ stats: { dig: {} } }]; }],
    ['time of day in a gate', (d) => { d.requires[0].relationship.gate.timeOfDay = ['night']; }],
    ['unknown meter', (d) => { d.requires[0].relationship.gate.meters = { luck: { min: 1 } }; }],
    ['bad mood', (d) => { d.nodes.a.visual.mood = 'sunny'; }],
    ['bad vault id', (d) => { d.nodes.a.choices[0].effects.vault_unlock = 'item'; }],
    ['bad alignment', (d) => { d.nodes.a.choices[0].effects.alignment_change = 'neutral'; }],
    ['negative credits', (d) => { d.nodes.a.choices[0].effects.grant_credits.amount = -5; }],
    ['reserved relationship flag', (d) => { d.nodes.a.choices[0].effects.relationship_set.layla.flags = { meters: true }; }],
  ])('rejects %s', (_name, mutate) => {
    const def = full();
    mutate(def);
    expect(validateDialogueDef(def).valid).toBe(false);
  });
});
