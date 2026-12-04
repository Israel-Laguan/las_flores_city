import { describe, expect, it } from '@jest/globals';
import {
  DIALOGUE_SCHEMA_VERSION,
  createSceneDef,
  createSceneOverlay,
  flag,
  sceneDefToJSON,
  sceneOverlayToJSON,
  type DialogueDef,
  type PlanDelta,
} from '@las-flores/api-contracts';
import {
  projectDialogueDefEdges,
  projectPlanEntityEdges,
  projectSceneDefEdges,
} from './entity-edges-projection.js';

describe('entity-edges-projection', () => {
  it('projects SceneDef location, cast, dialogue_refs, items, and availability flags', () => {
    const scene = createSceneDef({
      id: '00000000-0000-4000-8000-000000000001',
      slug: 'alley_intro',
      title: 'Alley Intro',
      description: 'An alley',
      location: '11111111-1111-4111-8111-111111111111',
      dialogue_refs: ['dlg_intro'],
      items: ['keycard'],
      role_slots: [{ slot_id: 'fixer', position: 'left', cast: 'marcus' }],
      availability: flag('prologue_done', true),
    });

    const edges = projectSceneDefEdges(scene);
    expect(edges.map((e) => `${e.edge_kind}->${e.to_type}:${e.to_slug}`)).toEqual([
      'at_location->location:11111111-1111-4111-8111-111111111111',
      'casts_character->character:marcus',
      'references_dialogue->dialogue:dlg_intro',
      'references_item->item:keycard',
      'requires_flag->flag:prologue_done',
    ]);
  });

  it('projects DialogueDef start, nodes, speakers, transitions, and choice-scoped flags', () => {
    const dlg: DialogueDef = {
      schema_version: DIALOGUE_SCHEMA_VERSION,
      slug: 'dlg_intro',
      title: 'Intro',
      start_node_id: 'n1',
      nodes: {
        n1: {
          id: 'n1',
          type: 'character',
          speaker_id: 'marcus',
          text: 'Hello',
          effects: { flag_set: { met_marcus: true } },
          choices: [
            {
              id: 'c1',
              text: 'Ask about keycard',
              next_node_id: 'n2',
              condition: flag('has_tip', true),
              effects: { flag_set: { asked_keycard: true, temp_hint: false } },
            },
          ],
        },
        n2: {
          id: 'n2',
          type: 'narrator',
          text: 'Done',
          is_end: true,
        },
      },
    };

    const edges = projectDialogueDefEdges(dlg);
    expect(edges).toContainEqual({
      from_type: 'dialogue',
      from_slug: 'dlg_intro',
      edge_kind: 'starts_at',
      to_type: 'dialogue_node',
      to_slug: 'dlg_intro:n1',
      attrs: { node_id: 'n1' },
    });
    expect(edges).toContainEqual({
      from_type: 'dialogue',
      from_slug: 'dlg_intro',
      edge_kind: 'has_node',
      to_type: 'dialogue_node',
      to_slug: 'dlg_intro:n1',
      attrs: { node_id: 'n1', type: 'character' },
    });
    expect(edges).toContainEqual({
      from_type: 'dialogue',
      from_slug: 'dlg_intro',
      edge_kind: 'speaks_in',
      to_type: 'character',
      to_slug: 'marcus',
      attrs: { node_id: 'n1' },
    });
    expect(edges).toContainEqual({
      from_type: 'dialogue_node',
      from_slug: 'dlg_intro:n1',
      edge_kind: 'sets_flag',
      to_type: 'flag',
      to_slug: 'met_marcus',
      attrs: { dialogue_slug: 'dlg_intro', node_id: 'n1', value: true },
    });
    expect(edges).toContainEqual({
      from_type: 'dialogue_node',
      from_slug: 'dlg_intro:n1',
      edge_kind: 'sets_flag',
      to_type: 'flag',
      to_slug: 'asked_keycard',
      attrs: { dialogue_slug: 'dlg_intro', node_id: 'n1', choice_id: 'c1', value: true },
    });
    expect(edges).toContainEqual({
      from_type: 'dialogue_node',
      from_slug: 'dlg_intro:n1',
      edge_kind: 'transitions_to',
      to_type: 'dialogue_node',
      to_slug: 'dlg_intro:n2',
      attrs: { dialogue_slug: 'dlg_intro', choice_id: 'c1' },
    });
    expect(edges).toContainEqual({
      from_type: 'dialogue_node',
      from_slug: 'dlg_intro:n1',
      edge_kind: 'requires_flag',
      to_type: 'flag',
      to_slug: 'has_tip',
      attrs: { dialogue_slug: 'dlg_intro', node_id: 'n1', choice_id: 'c1' },
    });
    expect(edges).toContainEqual({
      from_type: 'dialogue_node',
      from_slug: 'dlg_intro:n1',
      edge_kind: 'clears_flag',
      to_type: 'flag',
      to_slug: 'temp_hint',
      attrs: { dialogue_slug: 'dlg_intro', node_id: 'n1', choice_id: 'c1', value: false },
    });
  });

  it('projects PlanDelta[] across scene_def, scene_overlay, and dialogue', () => {
    const scene = createSceneDef({
      id: '00000000-0000-4000-8000-000000000001',
      slug: 'alley_intro',
      title: 'Alley',
      description: 'Desc',
      location: '11111111-1111-4111-8111-111111111111',
    });
    const overlay = createSceneOverlay({
      slug: 'ov_alley',
      base_scene_slug: 'alley_intro',
      ops: [{ op: 'add_items', items: ['badge'] }],
    });
    const dlg: DialogueDef = {
      schema_version: DIALOGUE_SCHEMA_VERSION,
      slug: 'dlg_alley',
      title: 'Alley Chat',
      start_node_id: 'a1',
      nodes: { a1: { id: 'a1', type: 'narrator', text: 'End', is_end: true } },
    };
    const deltas: PlanDelta[] = [
      { entity_type: 'scene_def', entity_slug: 'alley_intro', op: 'ADD', payload: sceneDefToJSON(scene), position: 0 },
      { entity_type: 'scene_overlay', entity_slug: 'ov_alley', op: 'ADD', payload: sceneOverlayToJSON(overlay), position: 1 },
      { entity_type: 'dialogue', entity_slug: 'dlg_alley', op: 'ADD', payload: dlg as unknown as Record<string, unknown>, position: 2 },
    ];
    const edges = projectPlanEntityEdges(deltas);
    expect(edges.some((e) => e.edge_kind === 'at_location' && e.from_slug === 'alley_intro')).toBe(true);
    expect(edges.some((e) => e.edge_kind === 'overlays_scene' && e.from_slug === 'ov_alley')).toBe(true);
    expect(edges.some((e) => e.edge_kind === 'references_item' && e.to_slug === 'badge')).toBe(true);
    expect(edges.some((e) => e.edge_kind === 'starts_at' && e.from_slug === 'dlg_alley')).toBe(true);
  });
});

describe('projectSceneDefEdges activity (SC-802)', () => {
  it('emits uses_activity for a base slot activity_slug', () => {
    const scene = createSceneDef({
      id: '00000000-0000-4000-8000-0000000000aa',
      slug: 'act_scene',
      title: 'T',
      description: 'D',
      location: '11111111-1111-4111-8111-111111111111',
      role_slots: [{ slot_id: 'a', cast: null, position: 'left', activity_slug: 'work' }],
    });
    expect(projectSceneDefEdges(scene).filter((e) => e.edge_kind === 'uses_activity')).toEqual([
      expect.objectContaining({ from_slug: 'act_scene', to_type: 'activity_def', to_slug: 'work', attrs: { slot_id: 'a' } }),
    ]);
  });
});
