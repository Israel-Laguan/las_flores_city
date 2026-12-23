// SC-901: every shipped dialogue must convert to a valid runtime DialogueDef.
import path from 'node:path';
import { describe, expect, it } from '@jest/globals';
import { EMPTY_GATE_CONTEXT, extractDialogueCharacterRefs, isOpen, sceneDefToJSON, validateScene } from '@las-flores/api-contracts';
import { legacyDialogueToDef } from '../../src/content/legacyDialogueToDef.js';
import { loadRuntimeContent } from '../../src/content/runtimeContent.js';

describe('shipped content as runtime definitions', () => {
  const content = loadRuntimeContent(path.resolve(__dirname, '../../../content'));

  it('converts every shipped dialogue, and only names characters that exist', async () => {
    const { dialogues, characterSlugs, warnings } = await content;
    expect(dialogues.length).toBeGreaterThan(80);
    expect(dialogues.flatMap((d) => extractDialogueCharacterRefs(d)).filter((r) => !characterSlugs.has(r.slug))).toEqual([]);
    expect(warnings.sort()).toMatchSnapshot();
  });

  it('always offers a Peter Jr. ending: a trusted friend who is not aligned enough for Ally still gets Distant', async () => {
    const start = (await content).dialogues.find((d) => d.slug === 'dialogue_pjr_act5_endings')!.nodes.pjr5_start;
    const flags = new Set(['pjr_friend_path']);
    const row = { trust: 58, familiarity: 39, tension: 8, alignment: 3, debt: 0, visibility: 0, status: 'STRANGER' as const };
    const ctx = { ...EMPTY_GATE_CONTEXT, relationships: new Map([['peter_van_der_meer_jr', row]]) };
    expect(start.choices!.filter((c) => isOpen(c, flags, ctx as never)).map((c) => c.id)).toEqual(['pjr5_branch_distant']);
  });

  it('gives every location a valid scene: its listed dialogues first, then those of the characters present', async () => {
    const { scenes } = await content;
    expect(scenes).toHaveLength(22);
    for (const s of scenes) expect(validateScene(sceneDefToJSON(s)).issues.filter((i) => i.severity === 'error')).toEqual([]);
    const refs = (slug: string) => scenes.find((s) => s.slug === slug)!.dialogue_refs;
    // Aria is only reachable at the welcome center through the fallback.
    expect(refs('welcome_center')).toContain('dialogue_first_contact');
    expect(refs('the_apartment').indexOf('dialogue_adeyemi_act1_apartment_visit')).toBeLessThan(refs('the_apartment').indexOf('dialogue_adeyemi_nm08'));
  });
});

describe('legacyDialogueToDef', () => {
  const CAM = '11111111-1111-4111-8111-111111111111';
  const tree = (choice: object, metadata: object = {}) => ({
    name: 'T', start_node_id: 'a', character_id: CAM, metadata,
    nodes: {
      a: { id: 'a', type: 'character', speaker_id: CAM, text: 'hi', choices: [{ id: 'c', text: 'go', next_node_id: 'b', ...choice }] },
      b: { id: 'b', type: 'character', speaker_id: CAM, text: 'bye', is_end: true },
    },
  });
  const convert = (choice: object, metadata?: object) => legacyDialogueToDef(tree(choice, metadata), 't', (id) => (id === CAM ? 'camila' : undefined)).def;

  it('keeps gate meaning: strict comparisons, any-of hidden_if, root metadata', () => {
    const def = convert(
      { required_relationship: { axes: { trust: 'gt:50' }, friendship: 'lt:3' }, hidden_if: { x: true, y: true }, required_posture: 'WARM' },
      { required_flags: { intro: true }, hidden_if: { done: true } },
    );
    const choice = def.nodes.a.choices![0];
    expect(choice.requires).toEqual([
      { relationship: { character: 'camila', gate: { axes: { trust: { min: 51 } }, meters: { friendship: { max: 2 } } } } },
      { relationship: { character: 'camila', gate: { posture: ['WARM'] }, assume_stranger: true } },
    ]);
    expect(isOpen({ condition: choice.condition }, new Set(['y']), EMPTY_GATE_CONTEXT)).toBe(false);
    expect(isOpen(def, new Set(), EMPTY_GATE_CONTEXT)).toBe(false);
    expect(isOpen(def, new Set(['intro']), EMPTY_GATE_CONTEXT)).toBe(true);
    expect(isOpen(def, new Set(['intro', 'done']), EMPTY_GATE_CONTEXT)).toBe(false);
  });

  it('compares fractional stats exactly', () => {
    const open = (choice: object, score: number) =>
      isOpen(convert(choice).nodes.a.choices![0], new Set(), { ...EMPTY_GATE_CONTEXT, stats: { score } });
    const at = (choice: object) => [-0.5, 0, 0.5, 1].map((score) => open(choice, score));
    expect(at({ required_stats: { score: 'gt:0' } })).toEqual([false, false, true, true]);
    expect(at({ required_stats: { score: 'lt:1' } })).toEqual([true, true, true, false]);
    expect(at({ required_stats: { score: 'gte:1' } })).toEqual([false, false, false, true]);
    expect(at({ hidden_if_stats: { score: 'gt:0' } })).toEqual([true, true, false, false]);
    expect(at({ hidden_if_stats: { score: 'lt:1' } })).toEqual([false, false, false, true]);
    // Any matching stat hides, every required stat must match.
    expect(open({ hidden_if_stats: { score: 'gt:0', other: 'lte:0' } }, 0)).toBe(false);
    expect(open({ required_stats: { score: 'gt:0', other: 'gt:0' } }, 1)).toBe(false);
  });

  it('applies relationship effects on narrator lines to the dialogue character, but not those of an unknown speaker', () => {
    const effect = { relationship_effect: { romance: 5 } };
    const withEnd = (end: object) => {
      const t = tree({ effects: effect });
      return legacyDialogueToDef({ ...t, nodes: { ...t.nodes, b: { id: 'b', type: 'narrator', text: 'bye', effects: effect, ...end } } }, 't', (id) => (id === CAM ? 'camila' : undefined)).def;
    };
    const delta = { relationship_delta: { camila: { romance: 5 } } };
    const narrated = withEnd({});
    expect(narrated.nodes.a.choices![0].effects).toEqual(delta);
    expect(narrated.nodes.b.effects).toEqual(delta);
    expect(withEnd({ speaker_id: '22222222-2222-4222-8222-222222222222' }).nodes.b.effects).toBeUndefined();
  });

  it('refuses what it cannot express instead of dropping it', () => {
    expect(() => convert({ join_mystery: 'm' })).toThrow(/join_mystery/);
    expect(() => convert({ required_stats: { dig: 'ne:1' } })).toThrow(/ne:1/);
    expect(() => convert({ hidden_if_relationship: { axes: { trust: 'gt:1', debt: 'gt:1' } } })).toThrow(/single condition/);
  });
});
