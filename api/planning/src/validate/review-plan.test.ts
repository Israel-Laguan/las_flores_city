import { TRUE, flag } from '@las-flores/api-contracts';
import { InMemoryContentLookup } from '../compile/content-lookup.js';
import { expandSceneShapedProposal } from '../intake/scene-shaped-intake.js';
import { reviewPlan } from './review-plan.js';
import type { PlanCanonLookup } from './tier2-ref-checker.js';

function makeLookup(): PlanCanonLookup {
  const base = new InMemoryContentLookup({
    locations: { '00000000-0000-0000-0000-000000000001': { districtWeather: 'clear' } },
    characters: ['sofia', 'elena'],
    dialogues: [],
  });
  return {
    locations: (ids) => base.locations(ids),
    characters: (slugs) => base.characters(slugs),
    dialogues: (slugs) => base.dialogues!(slugs),
    scenes: async () => new Set(),
    flags: async () => new Set(),
  };
}

describe('reviewPlan (SC-605 / SC-1008)', () => {
  const buildDeltas = () =>
    expandSceneShapedProposal({
      title: 'Docks Drop',
      description: 'Night docks',
      flags: [{ slug: 'met_sofia', meaning: 'Met Sofia', semantics: 'latching' }],
      facts: [{ fact_id: 'drive_is_fake', summary: 'Decoy drive', owner_character_id: 'sofia' }],
      dialogues: [
        {
          schema_version: 1,
          slug: 'sofia_docks',
          title: 'Docks',
          start_node_id: 'n1',
          nodes: {
            n1: {
              id: 'n1',
              type: 'character',
              speaker_id: 'sofia',
              text: 'Wait here.',
              choices: [{ id: 'c1', text: 'Wait', next_node_id: 'n2', time_block_cost: 1 }],
            },
            n2: {
              id: 'n2',
              type: 'narrator',
              text: 'Three hours passed.',
              is_end: true,
            },
          },
        },
      ],
      scene: {
        schema_version: 2,
        id: '00000000-0000-0000-0000-000000000010',
        slug: 'docks_drop',
        title: 'Docks Drop',
        description: 'Night docks',
        location: '00000000-0000-0000-0000-000000000001',
        time: 'night',
        weather: null,
        items: [],
        dialogue_refs: ['sofia_docks'],
        role_slots: [{ slot_id: 'lead', cast: 'sofia', position: 'left' }],
        slot_lines: [],
        availability: TRUE,
        priority: 0,
      },
    });

  it('passes when only warnings/hints are present', async () => {
    const deltas = buildDeltas();
    const report = await reviewPlan(
      {
        deltas,
        facts: [{ fact_id: 'drive_is_fake', summary: 'Decoy drive', owner_character_id: 'sofia' }],
        assertions: [{ character_id: 'sofia', fact_id: 'drive_is_fake', location: 'sofia_docks.n1' }],
        itemEvents: [{ op: 'acquire', character_id: 'player', item_id: 'usb_drive', source_scene: 'docks_drop' }],
      },
      makeLookup(),
    );

    expect(report.ok).toBe(true);
    expect(report.counts).toEqual({ error: 0, warning: 1, hint: 0 });
  });

  it('blocks when metagame or inventory errors are present', async () => {
    const deltas = buildDeltas();
    const report = await reviewPlan(
      {
        deltas,
        facts: [{ fact_id: 'drive_is_fake', summary: 'Decoy drive', owner_character_id: 'sofia' }],
        assertions: [{ character_id: 'elena', fact_id: 'drive_is_fake', location: 'sofia_docks.n2' }],
        itemEvents: [{ op: 'use', character_id: 'player', item_id: 'usb_drive', source_scene: 'docks_drop' }],
      },
      makeLookup(),
    );

    expect(report.ok).toBe(false);
    expect(report.counts.error).toBe(2);
  });

  it('auto-merges plan-added fact deltas into metagame check and validates itemEvent shapes', async () => {
    const deltas = buildDeltas();
    const report = await reviewPlan(
      {
        deltas,
        // Notice: `facts` omitted — `drive_is_fake` is picked up from the plan's ADD fact delta.
        assertions: [{ character_id: 'sofia', fact_id: 'drive_is_fake', location: 'sofia_docks.n1' }],
        itemEvents: [{ op: 'give', character_id: 'sofia', item_id: 'usb_drive', source_scene: 'docks_drop' }],
      },
      makeLookup(),
    );

    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.code === 'ITEM_EVENT_RECIPIENT_INVALID')).toBe(true);
    expect(report.issues.some((i) => i.code === 'METAGAME_UNKNOWN_FACT')).toBe(false);
  });

  it('does not throw on null itemEvents, malformed exposures, or malformed dialogue payloads and surfaces all issues', async () => {
    const report = await reviewPlan(
      {
        deltas: [{ entity_type: 'dialogue', entity_slug: 'bad_dlg', op: 'ADD', payload: { slug: 'bad_dlg' }, position: 0 }],
        exposures: [
          { exposure: { fact_refs: ['missing_fact'], source_scene: 'docks' } },
          { exposure: null as unknown as never },
        ],
        itemEvents: [null as unknown as never],
      },
      makeLookup(),
    );
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.path.startsWith('deltas[0].payload') && i.severity === 'error')).toBe(true);
    expect(report.issues.some((i) => i.code === 'ITEM_EVENT_NOT_OBJECT')).toBe(true);
    expect(report.issues.some((i) => i.code === 'METAGAME_UNKNOWN_FACT' && i.path === 'exposures[0].exposure.fact_refs')).toBe(true);
    expect(report.issues.some((i) => i.code === 'EXPOSURE_SHAPE_INVALID' && i.path === 'exposures[1].exposure')).toBe(true);
  });

  it('runs tier-3 anti-join and reachability checks when checkEdgesAndReachability is enabled', async () => {
    const deltas = buildDeltas();
    const dlgDelta = deltas.find((d) => d.entity_type === 'dialogue');
    const nodes = dlgDelta?.payload?.nodes as Record<string, Record<string, unknown>>;
    nodes.n_orphan = { id: 'n_orphan', type: 'narrator', text: 'Unreachable', is_end: true };
    nodes.n1.condition = flag('unwritten_flag', true);

    const report = await reviewPlan(
      {
        deltas,
        checkEdgesAndReachability: true,
        entryScenes: ['docks_drop'],
        strictFlags: true,
      },
      makeLookup(),
    );
    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'REACHABILITY_UNREACHABLE_NODE',
          severity: 'error',
        }),
        expect.objectContaining({
          code: 'TIER3_FLAG_READ_WITHOUT_WRITER',
          path: 'flag:unwritten_flag',
          severity: 'error',
        }),
      ]),
    );
  });
});

describe('reviewPlan relationship-delta targets (SC-812)', () => {
  const deltas = [
    {
      entity_type: 'dialogue' as const,
      entity_slug: 'rel_dlg',
      op: 'ADD' as const,
      position: 0,
      payload: {
        schema_version: 1,
        slug: 'rel_dlg',
        title: 'R',
        start_node_id: 'n1',
        nodes: { n1: { id: 'n1', type: 'narrator', text: 't', is_end: true, effects: { relationship_delta: { bob: { trust: 1 } } } } },
      },
    },
  ];
  test('flags a cameo target when characterTiers is provided; silent otherwise', async () => {
    const withTiers = await reviewPlan({ deltas, characterTiers: { bob: 'cameo' } }, makeLookup());
    expect(withTiers.issues.map((i) => i.code)).toContain('RELDELTA_TARGET_NOT_NAMED');
    expect(withTiers.ok).toBe(false);
    const without = await reviewPlan({ deltas }, makeLookup());
    expect(without.issues.map((i) => i.code)).not.toContain('RELDELTA_TARGET_NOT_NAMED');
  });
});
