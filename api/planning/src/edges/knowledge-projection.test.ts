import { PLAYER_CHARACTER_ID, type FactDef } from '@las-flores/api-contracts';
import { projectKnowsFactEdges } from './knowledge-projection.js';

describe('projectKnowsFactEdges (SC-1002)', () => {
  const facts: FactDef[] = [
    { fact_id: 'daniel_murdered', summary: 'Daniel was murdered', owner_character_id: 'sofia' },
    { fact_id: 'vault_code', summary: 'Code is 4092', owner_character_id: 'marco' },
  ];

  it('projects scene cast + player, respects excluded, and ignores thought-only exposures', () => {
    const edges = projectKnowsFactEdges({
      facts,
      exposures: [
        {
          sceneCast: ['sofia', 'elena', 'javier'],
          exposure: {
            fact_refs: ['daniel_murdered'],
            source_scene: 'docks_meet',
            acquired_via: 'told',
            excluded: ['javier'],
            story_beat: 'beat_1',
          },
        },
        {
          sceneCast: ['marco', 'elena'],
          exposure: {
            fact_refs: ['vault_code'],
            source_scene: 'marco_office',
            is_thought_only: true,
          },
        },
      ],
    });

    expect(edges.map((e) => [e.from_slug, e.to_slug, e.attrs.acquired_via, e.attrs.story_beat])).toEqual([
      ['sofia', 'daniel_murdered', 'told', 'beat_1'],
      ['elena', 'daniel_murdered', 'told', 'beat_1'],
      [PLAYER_CHARACTER_ID, 'daniel_murdered', 'told', 'beat_1'],
    ]);
  });

  it('supports explicit audience list and skips unregistered facts', () => {
    const edges = projectKnowsFactEdges({
      facts,
      exposures: [
        {
          exposure: {
            fact_refs: ['vault_code', 'unregistered_fact'],
            source_scene: 'whisper_corner',
            audience: ['elena'],
          },
        },
      ],
    });

    expect(edges).toHaveLength(1);
    expect(edges[0]?.from_slug).toBe('elena');
    expect(edges[0]?.to_slug).toBe('vault_code');
    expect(edges[0]?.attrs.acquired_via).toBe('witnessed');
  });

  it('inherits FactDef.story_beat when exposure omits story_beat', () => {
    const edges = projectKnowsFactEdges({
      facts: [{ fact_id: 'gated_secret', summary: 'Gated', story_beat: 'beat_2' }],
      exposures: [{ exposure: { fact_refs: ['gated_secret'], source_scene: 'office', audience: ['elena'] } }],
    });
    expect(edges[0]?.attrs.story_beat).toBe('beat_2');
  });
});
