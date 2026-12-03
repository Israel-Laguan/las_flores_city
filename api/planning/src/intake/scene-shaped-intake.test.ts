import { expandSceneShapedProposal } from './scene-shaped-intake.js';

describe('expandSceneShapedProposal (SC-601)', () => {
  it('expands a single scene proposal into ordered flags, facts, dialogues, scene_def, and overlays', () => {
    const deltas = expandSceneShapedProposal({
      title: 'Dockside Drop',
      description: 'Sofia hands over the drive.',
      flags: [{ slug: 'met_sofia', meaning: 'Met Sofia', semantics: 'latching' }],
      facts: [{ fact_id: 'drive_is_fake', summary: 'The drive is a decoy.' }],
      dialogues: [{ slug: 'sofia_docks', title: 'Docks', start_node_id: 'n1', nodes: {} }],
      scene: { slug: 'docks_drop', title: 'Dockside Drop', description: 'Night docks', location: '00000000-0000-0000-0000-000000000001' },
      overlays: [{ slug: 'docks_rain', base_scene_slug: 'docks_drop', priority: 10, ops: [] }],
    });

    expect(deltas.map((d) => [d.position, d.entity_type, d.entity_slug, d.op])).toEqual([
      [0, 'flag', 'met_sofia', 'ADD'],
      [1, 'fact', 'drive_is_fake', 'ADD'],
      [2, 'dialogue', 'sofia_docks', 'ADD'],
      [3, 'scene_def', 'docks_drop', 'ADD'],
      [4, 'scene_overlay', 'docks_rain', 'ADD'],
    ]);
  });

  it('handles non-object entries safely without throwing so Tier-1 can report them', () => {
    const deltas = expandSceneShapedProposal({
      title: 'Broken',
      description: 'Malformed',
      flags: [null as unknown as Record<string, unknown>],
      scene: undefined as unknown as Record<string, unknown>,
    });
    expect(deltas.map((d) => [d.entity_type, d.entity_slug, d.payload])).toEqual([
      ['flag', '', null],
      ['scene_def', '', null],
    ]);
  });
});
