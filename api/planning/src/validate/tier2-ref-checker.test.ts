import { flag, type PlanDelta } from '@las-flores/api-contracts';
import { InMemoryContentLookup } from '../compile/content-lookup.js';
import { deltaKey } from '../plan/merge-delta.js';
import { checkTier2PlanRefs, TIER2_ISSUE_CODES, type PlanCanonLookup } from './tier2-ref-checker.js';

function makeLookup(opts?: {
  scenes?: string[];
  flags?: string[];
  hashes?: Record<string, string>;
}): PlanCanonLookup {
  const base = new InMemoryContentLookup({
    locations: { loc_docks: { districtWeather: 'clear' } },
    characters: ['sofia', 'marco'],
    dialogues: ['canon_dlg'],
  });
  return {
    locations: (ids) => base.locations(ids),
    characters: (slugs) => base.characters(slugs),
    dialogues: (slugs) => base.dialogues!(slugs),
    scenes: async (slugs) => new Set(slugs.filter((s) => (opts?.scenes ?? []).includes(s))),
    flags: async (slugs) => new Set(slugs.filter((s) => (opts?.flags ?? []).includes(s))),
    canonHashes: opts?.hashes
      ? async (keys) => new Map(keys.filter((k) => k in opts.hashes!).map((k) => [k, opts.hashes![k]]))
      : undefined,
  };
}

describe('checkTier2PlanRefs (SC-604)', () => {
  it('resolves references against both canon and within-plan ADD deltas', async () => {
    const deltas: PlanDelta[] = [
      { entity_type: 'flag', entity_slug: 'plan_flag', op: 'ADD', payload: { slug: 'plan_flag' }, position: 0 },
      { entity_type: 'dialogue', entity_slug: 'plan_dlg', op: 'ADD', payload: { slug: 'plan_dlg', nodes: {} }, position: 1 },
      {
        entity_type: 'scene_def',
        entity_slug: 'docks_drop',
        op: 'ADD',
        payload: {
          location: 'loc_docks',
          role_slots: [{ slot_id: 'lead', cast: 'sofia' }],
          dialogue_refs: ['canon_dlg', 'plan_dlg'],
          availability: flag('plan_flag', true),
        },
        position: 2,
      },
      {
        entity_type: 'scene_overlay',
        entity_slug: 'docks_rain',
        op: 'ADD',
        payload: { base_scene_slug: 'docks_drop', availability: flag('canon_flag', true) },
        position: 3,
      },
    ];

    const res = await checkTier2PlanRefs(deltas, makeLookup({ flags: ['canon_flag'] }));
    expect(res.valid).toBe(true);
  });

  it('flags dangling refs, refs to entities deleted in the same plan, and stale base_hash', async () => {
    const deltas: PlanDelta[] = [
      { entity_type: 'dialogue', entity_slug: 'canon_dlg', op: 'DELETE', payload: null, base_hash: 'a'.repeat(64), position: 0 },
      {
        entity_type: 'scene_def',
        entity_slug: 'docks_drop',
        op: 'ADD',
        payload: {
          location: 'missing_loc',
          role_slots: [{ slot_id: 'lead', cast: 'ghost' }],
          dialogue_refs: ['canon_dlg'],
          availability: flag('missing_flag', true),
        },
        position: 1,
      },
    ];

    const res = await checkTier2PlanRefs(
      deltas,
      makeLookup({ hashes: { [deltaKey('dialogue', 'canon_dlg')]: 'b'.repeat(64) } }),
    );
    expect(res.valid).toBe(false);
    expect(res.issues.map((i) => i.code)).toEqual([
      TIER2_ISSUE_CODES.PLAN_DELTA_STALE_BASE_HASH,
      TIER2_ISSUE_CODES.TIER2_LOCATION_MISSING,
      TIER2_ISSUE_CODES.TIER2_CHARACTER_MISSING,
      TIER2_ISSUE_CODES.TIER2_DIALOGUE_MISSING,
      TIER2_ISSUE_CODES.TIER2_FLAG_MISSING,
    ]);
  });

  it('checks the root flags of a dialogue patch that has no nodes', async () => {
    const res = await checkTier2PlanRefs(
      [{ entity_type: 'dialogue', entity_slug: 'canon_dlg', op: 'MODIFY', payload: { condition: flag('missing_flag', true) }, position: 0 }],
      makeLookup({ flags: [] }),
    );
    expect(res.issues.map((i) => i.code)).toEqual([TIER2_ISSUE_CODES.TIER2_FLAG_MISSING]);
  });

  it('a derived canon flag needs its character, not a flag definition', async () => {
    const check = async (slug: string) => (await checkTier2PlanRefs(
      [{ entity_type: 'dialogue', entity_slug: 'canon_dlg', op: 'MODIFY', payload: { condition: flag(slug, true) }, position: 0 }],
      { ...makeLookup({ flags: [] }), characters: async (slugs) => new Set(slugs.filter((s) => s === 'camila_santander')) },
    )).issues.map((i) => i.code);
    expect(await check('canon_camila_santander_committed')).toEqual([]);
    expect(await check('canon_nobody_committed')).toEqual([TIER2_ISSUE_CODES.TIER2_CHARACTER_MISSING]);
    expect(await check('canon_typo')).toEqual([TIER2_ISSUE_CODES.TIER2_FLAG_MISSING]);
  });

  it('a patch that sets a canon flag is refused even when its character exists', async () => {
    const effects = { flag_set: { canon_camila_santander_committed: true } };
    const res = await checkTier2PlanRefs(
      [{ entity_type: 'dialogue', entity_slug: 'canon_dlg', op: 'MODIFY', payload: { nodes: { n: { effects, choices: [{ id: 'c', effects }] } } }, position: 0 }],
      { ...makeLookup({ flags: [] }), characters: async (slugs) => new Set(slugs) },
    );
    expect(res.issues.map((i) => i.code)).toEqual([TIER2_ISSUE_CODES.TIER2_FLAG_MISSING, TIER2_ISSUE_CODES.TIER2_FLAG_MISSING]);
  });

  it('checks dialogue speakers/flags, overlay ops, fact owners, and MODIFY $add patches', async () => {
    const deltas: PlanDelta[] = [
      {
        entity_type: 'dialogue',
        entity_slug: 'bad_dlg',
        op: 'ADD',
        payload: {
          schema_version: 1,
          slug: 'bad_dlg',
          title: 'Bad Dialogue',
          start_node_id: 'n1',
          nodes: {
            n1: {
              id: 'n1',
              type: 'character',
              speaker_id: 'ghost_speaker',
              text: 'Hi',
              condition: flag('missing_dlg_flag', true),
            },
          },
        },
        position: 0,
      },
      {
        entity_type: 'scene_overlay',
        entity_slug: 'ov_bad',
        op: 'ADD',
        payload: {
          base_scene_slug: 'canon_scene',
          ops: [
            { op: 'cast_slot', slot_id: 'lead', cast: 'ghost_cast' },
            { op: 'add_dialogue_refs', refs: ['ghost_dlg'] },
          ],
        },
        position: 1,
      },
      {
        entity_type: 'fact',
        entity_slug: 'f1',
        op: 'ADD',
        payload: { fact_id: 'f1', summary: 'Secret', owner_character_id: 'ghost_owner' },
        position: 2,
      },
      {
        entity_type: 'scene_def',
        entity_slug: 'canon_scene',
        op: 'MODIFY',
        payload: { dialogue_refs: { $add: ['ghost_patch_dlg'] } },
        position: 3,
      },
    ];

    const res = await checkTier2PlanRefs(deltas, makeLookup({ scenes: ['canon_scene'] }));
    expect(res.valid).toBe(false);
    expect(res.issues.map((i) => i.code)).toEqual([
      TIER2_ISSUE_CODES.TIER2_CHARACTER_MISSING,
      TIER2_ISSUE_CODES.TIER2_FLAG_MISSING,
      TIER2_ISSUE_CODES.TIER2_CHARACTER_MISSING,
      TIER2_ISSUE_CODES.TIER2_DIALOGUE_MISSING,
      TIER2_ISSUE_CODES.TIER2_CHARACTER_MISSING,
      TIER2_ISSUE_CODES.TIER2_DIALOGUE_MISSING,
    ]);
  });

  it('flags TIER2_SCENE_MISSING for missing or same-plan-deleted base_scene_slug and ignores empty speaker_id', async () => {
    const deltas: PlanDelta[] = [
      { entity_type: 'scene_def', entity_slug: 'deleted_scene', op: 'DELETE', payload: null, position: 0 },
      { entity_type: 'scene_overlay', entity_slug: 'ov_missing', op: 'ADD', payload: { base_scene_slug: 'nowhere' }, position: 1 },
      { entity_type: 'scene_overlay', entity_slug: 'ov_deleted', op: 'ADD', payload: { base_scene_slug: 'deleted_scene' }, position: 2 },
      {
        entity_type: 'dialogue',
        entity_slug: 'narrator_dlg',
        op: 'ADD',
        payload: { slug: 'narrator_dlg', nodes: { n1: { id: 'n1', type: 'narrator', speaker_id: '', text: 'Hi' } } },
        position: 3,
      },
    ];
    const res = await checkTier2PlanRefs(deltas, makeLookup({ scenes: ['deleted_scene'] }));
    expect(res.valid).toBe(false);
    expect(res.issues.map((i) => i.code)).toEqual([
      TIER2_ISSUE_CODES.TIER2_SCENE_MISSING,
      TIER2_ISSUE_CODES.TIER2_SCENE_MISSING,
    ]);
  });

  it('checks flags in partial MODIFY dialogue patches and preserves $add in issue paths', async () => {
    const deltas: PlanDelta[] = [
      {
        entity_type: 'dialogue',
        entity_slug: 'canon_dlg',
        op: 'MODIFY',
        payload: {
          nodes: {
            n1: {
              id: 'n1',
              condition: flag('missing_modify_flag', true),
            },
          },
        },
        position: 0,
      },
      {
        entity_type: 'scene_def',
        entity_slug: 'canon_scene',
        op: 'MODIFY',
        payload: { dialogue_refs: { $add: ['missing_ref'] } },
        position: 1,
      },
    ];
    const res = await checkTier2PlanRefs(deltas, makeLookup());
    expect(res.valid).toBe(false);
    expect(res.issues.map((i) => [i.code, i.path])).toEqual([
      [TIER2_ISSUE_CODES.TIER2_FLAG_MISSING, 'deltas[0].payload.nodes.n1.condition'],
      [TIER2_ISSUE_CODES.TIER2_DIALOGUE_MISSING, 'deltas[1].payload.dialogue_refs.$add[0]'],
    ]);
  });
});
