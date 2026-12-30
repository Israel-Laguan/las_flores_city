import { describe, expect, it } from '@jest/globals';
import type { EntityEdgeRow } from '@las-flores/api-contracts';
import { TIER3_ISSUE_CODES, checkTier3AntiJoins } from './tier3-anti-join-checker.js';

describe('checkTier3AntiJoins', () => {
  it('detects read-without-writer and written-never-read flags', () => {
    const edges: EntityEdgeRow[] = [
      { from_type: 'scene_def', from_slug: 's1', edge_kind: 'requires_flag', to_type: 'flag', to_slug: 'unread_ok', attrs: {} },
      { from_type: 'dialogue_node', from_slug: 'd1:n1', edge_kind: 'sets_flag', to_type: 'flag', to_slug: 'unread_ok', attrs: {} },
      { from_type: 'scene_def', from_slug: 's1', edge_kind: 'requires_flag', to_type: 'flag', to_slug: 'never_set', attrs: {} },
      { from_type: 'dialogue_node', from_slug: 'd1:n2', edge_kind: 'sets_flag', to_type: 'flag', to_slug: 'dead_write', attrs: {} },
    ];

    const warnRes = checkTier3AntiJoins({ edges });
    expect(warnRes.valid).toBe(true);
    expect(warnRes.issues.map((i) => i.code)).toEqual([
      TIER3_ISSUE_CODES.TIER3_FLAG_READ_WITHOUT_WRITER,
      TIER3_ISSUE_CODES.TIER3_FLAG_WRITTEN_NEVER_READ,
    ]);

    const strictRes = checkTier3AntiJoins({ edges, strictFlags: true });
    expect(strictRes.valid).toBe(false);
    expect(strictRes.issues[0].severity).toBe('error');
  });

  it('a derived canon flag is neither dangling nor missing a writer', () => {
    const edges: EntityEdgeRow[] = [
      { from_type: 'scene_def', from_slug: 's1', edge_kind: 'requires_flag', to_type: 'flag', to_slug: 'canon_camila_santander_committed', attrs: {} },
    ];
    expect(checkTier3AntiJoins({ edges, strictFlags: true, knownTargets: { flag: new Set() } }).issues).toEqual([]);
  });

  it('detects orphan overlays and dangling targets against knownTargets', () => {
    const edges: EntityEdgeRow[] = [
      { from_type: 'scene_overlay', from_slug: 'ov_1', edge_kind: 'overlays_scene', to_type: 'scene_def', to_slug: 'missing_scene', attrs: {} },
      { from_type: 'scene_def', from_slug: 's1', edge_kind: 'casts_character', to_type: 'character', to_slug: 'ghost_npc', attrs: {} },
    ];

    const res = checkTier3AntiJoins({
      edges,
      knownTargets: {
        scene_def: new Set(['s1']),
        character: new Set(['marcus']),
      },
    });
    expect(res.valid).toBe(false);
    expect(res.issues.map((i) => i.code)).toEqual([
      TIER3_ISSUE_CODES.TIER3_ORPHAN_OVERLAY,
      TIER3_ISSUE_CODES.TIER3_DANGLING_EDGE_TARGET,
    ]);
  });
});
