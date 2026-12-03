import { describe, expect, it } from '@jest/globals';
import {
  DIALOGUE_SCHEMA_VERSION,
  createSceneDef,
  createSceneOverlay,
  type DialogueDef,
  type EntityEdgeRow,
} from '@las-flores/api-contracts';
import { projectDialogueDefEdges, projectSceneDefEdges } from '../edges/entity-edges-projection.js';
import { projectSceneOverlayEdges } from '../edges/overlay-edge-projection.js';
import {
  REACHABILITY_ISSUE_CODES,
  checkGraphReachability,
  computeReachableNodes,
} from './reachability-checker.js';

describe('reachability-checker', () => {
  it('handles cycles safely in computeReachableNodes', () => {
    const edges: EntityEdgeRow[] = [
      { from_type: 'dialogue_node', from_slug: 'd:a', edge_kind: 'transitions_to', to_type: 'dialogue_node', to_slug: 'd:b', attrs: {} },
      { from_type: 'dialogue_node', from_slug: 'd:b', edge_kind: 'transitions_to', to_type: 'dialogue_node', to_slug: 'd:a', attrs: {} },
    ];
    const res = computeReachableNodes(edges, [{ type: 'dialogue_node', slug: 'd:a' }]);
    expect([...res.reachable]).toEqual(['dialogue_node:d:a', 'dialogue_node:d:b']);
    expect(res.depthByNode.get('dialogue_node:d:b')).toBe(1);
  });

  it('flags unreachable dialogue nodes and unreferenced dialogues', () => {
    const scene = createSceneDef({
      id: '00000000-0000-4000-8000-000000000001',
      slug: 's1',
      title: 'S1',
      description: 'D1',
      location: '11111111-1111-4111-8111-111111111111',
      dialogue_refs: ['dlg_main'],
    });
    const overlay = createSceneOverlay({
      slug: 'ov_s1',
      base_scene_slug: 's1',
      ops: [{ op: 'add_dialogue_refs', refs: ['dlg_ov'] }],
    });
    const dlgMain: DialogueDef = {
      schema_version: DIALOGUE_SCHEMA_VERSION,
      slug: 'dlg_main',
      title: 'Main',
      start_node_id: 'n1',
      nodes: {
        n1: { id: 'n1', type: 'narrator', text: 'Start', choices: [{ id: 'c1', text: 'Go', next_node_id: 'n2' }] },
        n2: { id: 'n2', type: 'narrator', text: 'End', is_end: true },
        n_orphan: { id: 'n_orphan', type: 'narrator', text: 'Never reached', is_end: true },
      },
    };
    const dlgOv: DialogueDef = {
      schema_version: DIALOGUE_SCHEMA_VERSION,
      slug: 'dlg_ov',
      title: 'Overlay',
      start_node_id: 'o1',
      nodes: { o1: { id: 'o1', type: 'narrator', text: 'Hi', is_end: true } },
    };
    const dlgUnused: DialogueDef = {
      schema_version: DIALOGUE_SCHEMA_VERSION,
      slug: 'dlg_unused',
      title: 'Unused',
      start_node_id: 'u1',
      nodes: { u1: { id: 'u1', type: 'narrator', text: 'Orphan', is_end: true } },
    };

    const edges: EntityEdgeRow[] = [
      ...projectSceneDefEdges(scene),
      ...projectSceneOverlayEdges(overlay),
      ...projectDialogueDefEdges(dlgMain),
      ...projectDialogueDefEdges(dlgOv),
      ...projectDialogueDefEdges(dlgUnused),
    ];

    const res = checkGraphReachability({ edges, entryScenes: ['s1'] });
    expect(res.valid).toBe(false);
    expect(res.issues).toEqual([
      expect.objectContaining({
        code: REACHABILITY_ISSUE_CODES.REACHABILITY_UNREACHABLE_NODE,
        path: 'dialogue:dlg_main.nodes.dlg_main:n_orphan',
        severity: 'error',
      }),
      expect.objectContaining({
        code: REACHABILITY_ISSUE_CODES.REACHABILITY_UNREACHABLE_DIALOGUE,
        path: 'dialogue:dlg_unused',
        severity: 'warning',
      }),
    ]);
  });
});
