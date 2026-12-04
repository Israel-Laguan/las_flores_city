// scripts/check-look-gate.mjs
// SC-E8: deterministic CI gate for the look/mob-pool/activity model on built dist output.

import assert from 'node:assert/strict';
import { createSceneOverlay, isValidEntityEdgeRow, resolveLookVariant, validateActivityDef, validateLook } from '../api/contracts/dist/index.js';
import { checkAssetCoverage, projectMobPoolEdges, projectSceneOverlayEdges } from '../api/planning/dist/index.js';

const H = 'c'.repeat(64);
const mkLook = (owner, look, variants) => ({
  owner_kind: 'character', owner_slug: owner, look, variants: variants.map((variant) => ({ variant, content_hash: H })),
});

assert.equal(validateActivityDef({ slug: 'chat', verb: 'talk', completion: { type: 'none' } }).valid, true);
assert.equal(validateLook(mkLook('valentina', 'default', ['default'])).valid, true);
assert.equal(resolveLookVariant([mkLook('v', 'default', ['default'])], { look: 'default', variant: 'angry' }).step, 'expression_degraded');

const named = checkAssetCoverage({
  subjects: [{ character_slug: 'v', tier: 'named', looks: [mkLook('v', 'winter', ['default'])] }],
  pool_looks: new Map(),
  requests: [],
});
assert.equal(named.valid, false, 'a named character missing its base look must fail');

const poolEdges = projectMobPoolEdges([{ slug: 'dockers', looks: ['a'] }], [{ character_slug: 'm1', pool_slug: 'dockers' }]);
assert.ok(poolEdges.every(isValidEntityEdgeRow));
assert.ok(poolEdges.some((e) => e.edge_kind === 'character_uses_pool'));

const overlay = createSceneOverlay({
  slug: 'ov', base_scene_slug: 's', ops: [{ op: 'set_slot_activity', slot_id: 'a', activity_slug: 'chat' }],
});
assert.ok(projectSceneOverlayEdges(overlay).some((e) => e.edge_kind === 'uses_activity'));

console.log('look/asset gate: ok');
