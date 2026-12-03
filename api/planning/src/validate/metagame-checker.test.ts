import type { FactDef } from '@las-flores/api-contracts';
import { projectKnowsFactEdges } from '../edges/knowledge-projection.js';
import { checkMetagame, METAGAME_ISSUE_CODES } from './metagame-checker.js';

describe('checkMetagame (SC-1003)', () => {
  const facts: FactDef[] = [
    { fact_id: 'daniel_murdered', summary: 'Daniel was murdered', owner_character_id: 'sofia' },
  ];

  const edges = projectKnowsFactEdges({
    facts,
    exposures: [
      {
        sceneCast: ['elena'],
        exposure: { fact_refs: ['daniel_murdered'], source_scene: 'docks_meet', story_beat: 'beat_2' },
      },
    ],
  });

  it('allows registry owners and characters who acquired the fact at or before story_beat', () => {
    const res = checkMetagame({
      facts,
      edges,
      beatOrder: ['beat_1', 'beat_2', 'beat_3'],
      assertions: [
        { character_id: 'sofia', fact_id: 'daniel_murdered', location: 'dlg.n1', story_beat: 'beat_1' },
        { character_id: 'elena', fact_id: 'daniel_murdered', location: 'dlg.n2', story_beat: 'beat_3' },
      ],
    });
    expect(res.valid).toBe(true);
  });

  it('flags unearned assertions, beat-order violations, and unknown facts with fix hints', () => {
    const res = checkMetagame({
      facts,
      edges,
      beatOrder: ['beat_1', 'beat_2', 'beat_3'],
      assertions: [
        { character_id: 'javier', fact_id: 'daniel_murdered', location: 'dlg.n3', story_beat: 'beat_3' },
        { character_id: 'elena', fact_id: 'daniel_murdered', location: 'dlg.n4', story_beat: 'beat_1' },
        { character_id: 'sofia', fact_id: 'ghost_fact', location: 'dlg.n5' },
      ],
    });

    expect(res.valid).toBe(false);
    expect(res.issues.map((i) => i.code)).toEqual([
      METAGAME_ISSUE_CODES.METAGAME_UNEARNED_FACT,
      METAGAME_ISSUE_CODES.METAGAME_UNEARNED_FACT,
      METAGAME_ISSUE_CODES.METAGAME_UNKNOWN_FACT,
    ]);
    expect(res.issues[0]?.message).toContain('add acquisition scene or gate line behind flag');
  });
});
