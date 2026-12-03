import { describe, expect, it } from '@jest/globals';
import {
  ENTITY_EDGE_KINDS,
  ENTITY_TYPES,
  entityEdgeKey,
  isKnownEdgeKind,
  isKnownEntityType,
  isValidEntityEdgeRow,
} from './entity-edge.js';

describe('entity-edge contract', () => {
  it('recognizes known entity types and edge kinds', () => {
    for (const t of ENTITY_TYPES) expect(isKnownEntityType(t)).toBe(true);
    for (const k of ENTITY_EDGE_KINDS) expect(isKnownEdgeKind(k)).toBe(true);
    expect(isKnownEntityType('bogus')).toBe(false);
    expect(isKnownEdgeKind('bogus')).toBe(false);
  });

  it('produces identical keys regardless of attrs key insertion order', () => {
    const a = {
      from_type: 'scene_overlay',
      from_slug: 'ov_1',
      edge_kind: 'overlays_scene',
      to_type: 'scene_def',
      to_slug: 'sc_1',
      attrs: { priority: 10, note: 'hi', ignored: undefined },
    };
    const b = {
      from_type: 'scene_overlay',
      from_slug: 'ov_1',
      edge_kind: 'overlays_scene',
      to_type: 'scene_def',
      to_slug: 'sc_1',
      attrs: { note: 'hi', priority: 10 },
    };
    expect(entityEdgeKey(a)).toBe(entityEdgeKey(b));
  });

  it('validates EntityEdgeRow shape', () => {
    expect(
      isValidEntityEdgeRow({
        from_type: 'scene_def',
        from_slug: 'alley',
        edge_kind: 'at_location',
        to_type: 'location',
        to_slug: 'loc_1',
        attrs: {},
      }),
    ).toBe(true);
    expect(isValidEntityEdgeRow({ from_type: '', from_slug: 'a', edge_kind: 'b', to_type: 'c', to_slug: 'd', attrs: {} })).toBe(false);
    expect(isValidEntityEdgeRow(null)).toBe(false);
  });
});
