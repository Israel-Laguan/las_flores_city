import type { ContentTier, DialogueDef } from '@las-flores/api-contracts';
import { checkRelationshipDeltaTargets } from './relationship-delta-checker.js';

const tiers: Record<string, ContentTier> = { camila: 'named', bob: 'cameo', thug: 'mob' };
const dlg = {
  nodes: {
    n1: { id: 'n1', type: 'narrator', text: 't', effects: { relationship_delta: { camila: { trust: 1 }, thug: { trust: 1 } } },
      choices: [{ id: 'c', text: 'x', next_node_id: 'n1', effects: { relationship_delta: { bob: { trust: 1 }, ghost: { trust: 1 } } } }] },
  },
} as unknown as Pick<DialogueDef, 'nodes'>;

describe('checkRelationshipDeltaTargets (SC-812)', () => {
  test('flags cameo, mob and unknown targets; accepts named', () => {
    const r = checkRelationshipDeltaTargets(dlg, (s) => tiers[s]);
    expect(r.issues.map((i) => `${i.code} ${i.path}`)).toEqual([
      'RELDELTA_TARGET_NOT_NAMED nodes.n1.effects.relationship_delta.thug',
      'RELDELTA_TARGET_NOT_NAMED nodes.n1.choices[0].effects.relationship_delta.bob',
      'RELDELTA_TARGET_UNKNOWN nodes.n1.choices[0].effects.relationship_delta.ghost',
    ]);
    expect(r.valid).toBe(false);
  });
});
