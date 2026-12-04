import { describe, expect, it } from '@jest/globals';
import { and, createSceneOverlay, flag } from '@las-flores/api-contracts';
import { projectSceneOverlayEdges } from './overlay-edge-projection.js';

describe('projectSceneOverlayEdges', () => {
  it('projects overlays_scene, availability flags, dialogue refs, items, and cast slots', () => {
    const overlay = createSceneOverlay({
      slug: 'ov_alley_rain',
      base_scene_slug: 'alley_intro',
      priority: 10,
      availability: and([flag('met_marcus', true), flag('rain_started', true)]),
      ops: [
        { op: 'add_dialogue_refs', refs: ['dlg_rain_chat'] },
        { op: 'add_items', items: ['umbrella'] },
        {
          op: 'add_role_slot',
          slot: { slot_id: 'witness', position: 'left', cast: 'elena' },
        },
        { op: 'cast_slot', slot_id: 'fixer', cast: 'marcus' },
        { op: 'cast_slot', slot_id: 'empty_slot', cast: null },
      ],
    });

    const edges = projectSceneOverlayEdges(overlay);
    expect(edges).toEqual([
      {
        from_type: 'scene_overlay',
        from_slug: 'ov_alley_rain',
        edge_kind: 'overlays_scene',
        to_type: 'scene_def',
        to_slug: 'alley_intro',
        attrs: { priority: 10 },
      },
      {
        from_type: 'scene_overlay',
        from_slug: 'ov_alley_rain',
        edge_kind: 'requires_flag',
        to_type: 'flag',
        to_slug: 'met_marcus',
        attrs: {},
      },
      {
        from_type: 'scene_overlay',
        from_slug: 'ov_alley_rain',
        edge_kind: 'requires_flag',
        to_type: 'flag',
        to_slug: 'rain_started',
        attrs: {},
      },
      {
        from_type: 'scene_overlay',
        from_slug: 'ov_alley_rain',
        edge_kind: 'references_dialogue',
        to_type: 'dialogue',
        to_slug: 'dlg_rain_chat',
        attrs: {},
      },
      {
        from_type: 'scene_overlay',
        from_slug: 'ov_alley_rain',
        edge_kind: 'references_item',
        to_type: 'item',
        to_slug: 'umbrella',
        attrs: {},
      },
      {
        from_type: 'scene_overlay',
        from_slug: 'ov_alley_rain',
        edge_kind: 'casts_character',
        to_type: 'character',
        to_slug: 'elena',
        attrs: { slot_id: 'witness' },
      },
      {
        from_type: 'scene_overlay',
        from_slug: 'ov_alley_rain',
        edge_kind: 'casts_character',
        to_type: 'character',
        to_slug: 'marcus',
        attrs: { slot_id: 'fixer' },
      },
    ]);
  });
});

describe('uses_activity edges (SC-802)', () => {
  test('add_role_slot with activity_slug projects uses_activity independently of cast', () => {
    const o = createSceneOverlay({
      slug: 'ov_act',
      base_scene_slug: 's',
      ops: [{ op: 'add_role_slot', slot: { slot_id: 'g', cast: null, position: 'left', activity_slug: 'wait' } }],
    });
    expect(projectSceneOverlayEdges(o).filter((e) => e.edge_kind === 'uses_activity')).toEqual([
      expect.objectContaining({ from_slug: 'ov_act', to_type: 'activity_def', to_slug: 'wait', attrs: { slot_id: 'g' } }),
    ]);
  });
});

describe('set_slot_activity edges (SC-802)', () => {
  const edgesFor = (activity_slug: string | null) =>
    projectSceneOverlayEdges(
      createSceneOverlay({ slug: 'ov_set', base_scene_slug: 's', ops: [{ op: 'set_slot_activity', slot_id: 'g', activity_slug }] }),
    ).filter((e) => e.edge_kind === 'uses_activity');
  it('emits uses_activity for a slug and nothing for null', () => {
    expect(edgesFor('work')).toEqual([expect.objectContaining({ to_type: 'activity_def', to_slug: 'work', attrs: { slot_id: 'g' } })]);
    expect(edgesFor(null)).toEqual([]);
  });
});
