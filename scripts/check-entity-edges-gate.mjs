// scripts/check-entity-edges-gate.mjs
// SC-E7: Deterministic CI gate verifying entity_edges projection, Tier-3 anti-joins, and reachability.

import assert from 'node:assert/strict';
import {
  DIALOGUE_SCHEMA_VERSION,
  createSceneDef,
  createSceneOverlay,
  flag,
  sceneDefToJSON,
  sceneOverlayToJSON,
} from '../api/contracts/dist/index.js';
import {
  REACHABILITY_ISSUE_CODES,
  TIER3_ISSUE_CODES,
  checkGraphReachability,
  checkTier3AntiJoins,
  projectDialogueDefEdges,
  projectPlanEntityEdges,
  projectSceneOverlayEdges,
} from '../api/planning/dist/index.js';

const validScene = createSceneDef({
  id: '00000000-0000-4000-8000-000000000001',
  slug: 'docks_intro',
  title: 'Docks Intro',
  description: 'Opening scene at the docks.',
  location: '11111111-1111-4111-8111-111111111111',
  dialogue_refs: ['dlg_docks'],
  role_slots: [{ slot_id: 'fixer', position: 'left', cast: 'marcus' }],
  availability: flag('prologue_ready', true),
});

const validOverlay = createSceneOverlay({
  slug: 'ov_docks_rain',
  base_scene_slug: 'docks_intro',
  priority: 5,
  availability: flag('prologue_ready', true),
  ops: [{ op: 'add_dialogue_refs', refs: ['dlg_rain'] }],
});

const validDialogue = {
  schema_version: DIALOGUE_SCHEMA_VERSION,
  slug: 'dlg_docks',
  title: 'Docks Chat',
  start_node_id: 'n1',
  nodes: {
    n1: {
      id: 'n1',
      type: 'character',
      speaker_id: 'marcus',
      text: 'You made it.',
      effects: { flag_set: { prologue_ready: true } },
      choices: [{ id: 'c1', text: 'Continue', next_node_id: 'n2' }],
    },
    n2: { id: 'n2', type: 'narrator', text: 'End.', is_end: true },
  },
};

const validOverlayDialogue = {
  schema_version: DIALOGUE_SCHEMA_VERSION,
  slug: 'dlg_rain',
  title: 'Rain Chat',
  start_node_id: 'r1',
  nodes: { r1: { id: 'r1', type: 'narrator', text: 'Rain falls.', is_end: true } },
};

const validDeltas = [
  { entity_type: 'scene_def', entity_slug: 'docks_intro', op: 'ADD', payload: sceneDefToJSON(validScene), position: 0 },
  { entity_type: 'scene_overlay', entity_slug: 'ov_docks_rain', op: 'ADD', payload: sceneOverlayToJSON(validOverlay), position: 1 },
  { entity_type: 'dialogue', entity_slug: 'dlg_docks', op: 'ADD', payload: validDialogue, position: 2 },
  { entity_type: 'dialogue', entity_slug: 'dlg_rain', op: 'ADD', payload: validOverlayDialogue, position: 3 },
];

const validEdges = projectPlanEntityEdges(validDeltas);

const validTier3 = checkTier3AntiJoins({
  edges: validEdges,
  knownTargets: {
    scene_def: new Set(['docks_intro']),
    location: new Set(['11111111-1111-4111-8111-111111111111']),
    character: new Set(['marcus']),
    dialogue: new Set(['dlg_docks', 'dlg_rain']),
    dialogue_node: new Set(['dlg_docks:n1', 'dlg_docks:n2', 'dlg_rain:r1']),
    flag: new Set(['prologue_ready']),
  },
  strictFlags: true,
});
assert.equal(validTier3.valid, true, `Expected valid Tier-3 graph, got: ${JSON.stringify(validTier3.issues)}`);

const validReach = checkGraphReachability({
  edges: validEdges,
  entryScenes: ['docks_intro'],
  strictDialogues: true,
});
assert.equal(validReach.valid, true, `Expected valid reachability, got: ${JSON.stringify(validReach.issues)}`);

// Broken graph must fail both Tier-3 (orphan overlay, missing flag writer, dangling dialogue_node) and reachability.
const brokenOverlay = createSceneOverlay({
  slug: 'ov_orphan',
  base_scene_slug: 'missing_scene',
  availability: flag('never_written_flag', true),
});
const brokenDialogue = {
  schema_version: DIALOGUE_SCHEMA_VERSION,
  slug: 'dlg_broken',
  title: 'Broken',
  start_node_id: 'b1',
  nodes: {
    b1: {
      id: 'b1',
      type: 'narrator',
      text: 'Start',
      choices: [{ id: 'c_dangling', text: 'Bad jump', next_node_id: 'missing_node' }],
    },
    b_dead: { id: 'b_dead', type: 'narrator', text: 'Unreachable', is_end: true },
  },
};
const brokenEdges = [
  ...projectSceneOverlayEdges(brokenOverlay),
  ...projectDialogueDefEdges(brokenDialogue),
];

const brokenTier3 = checkTier3AntiJoins({
  edges: brokenEdges,
  knownTargets: {
    scene_def: new Set(['docks_intro']),
    dialogue_node: new Set(['dlg_broken:b1', 'dlg_broken:b_dead']),
  },
  strictFlags: true,
});
assert.equal(brokenTier3.valid, false);
assert.ok(brokenTier3.issues.some((i) => i.code === TIER3_ISSUE_CODES.TIER3_ORPHAN_OVERLAY));
assert.ok(brokenTier3.issues.some((i) => i.code === TIER3_ISSUE_CODES.TIER3_FLAG_READ_WITHOUT_WRITER));
assert.ok(brokenTier3.issues.some((i) => i.code === TIER3_ISSUE_CODES.TIER3_DANGLING_EDGE_TARGET));

const brokenReach = checkGraphReachability({
  edges: brokenEdges,
  entryScenes: ['docks_intro'],
  strictDialogues: true,
});
assert.equal(brokenReach.valid, false);
assert.ok(brokenReach.issues.some((i) => i.code === REACHABILITY_ISSUE_CODES.REACHABILITY_UNREACHABLE_NODE));
assert.ok(brokenReach.issues.some((i) => i.code === REACHABILITY_ISSUE_CODES.REACHABILITY_UNREACHABLE_DIALOGUE));

console.log(`Entity edges CI gate passed (${validEdges.length} valid edges verified, broken graph rejected).`);
