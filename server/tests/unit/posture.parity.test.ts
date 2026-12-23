// api/contracts cannot import shared, so it carries a copy of the posture rules. Keep them equal until legacy goes.
import { expect, it } from '@jest/globals';
import { derivePosture } from '@las-flores/api-contracts';
import { RelationshipStatusSchema, derivePosture as legacy } from '@las-flores/shared';

it('derives the same posture as shared for every threshold and status', () => {
  const values = [-100, -21, -20, 0, 19, 20, 29, 30, 39, 40, 49, 50, 59, 60, 100];
  const mismatches: unknown[] = [];
  for (const status of RelationshipStatusSchema.options)
    for (const trust of values) for (const familiarity of values) for (const alignment of [-21, -20, 0]) for (const tension of values) {
      const axes = { trust, familiarity, alignment, tension, debt: 0, visibility: 0 };
      const old = legacy({ axes, status, bond: 0, vibe: 0, romance: 0, friendship: 0, flags: {}, memory: {} });
      if (derivePosture({ ...axes, status }) !== old) mismatches.push({ ...axes, status, old });
    }
  expect(mismatches).toEqual([]);
});
