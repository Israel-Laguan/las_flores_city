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

  it('produces identical keys regardless of nested attrs key insertion order', () => {
    const a = {
      from_type: 'scene_overlay' as const,
      from_slug: 'ov_1',
      edge_kind: 'overlays_scene' as const,
      to_type: 'scene_def' as const,
      to_slug: 'sc_1',
      attrs: { priority: 10, meta: { b: 2, a: 1 }, ignored: undefined },
    };
    const b = {
      from_type: 'scene_overlay' as const,
      from_slug: 'ov_1',
      edge_kind: 'overlays_scene' as const,
      to_type: 'scene_def' as const,
      to_slug: 'sc_1',
      attrs: { meta: { a: 1, b: 2 }, priority: 10 },
    };
    expect(entityEdgeKey(a)).toBe(entityEdgeKey(b));
  });

  it('distinguishes delimiter-containing slugs injectively', () => {
    const a = {
      from_type: 'dialogue_node' as const,
      from_slug: 'a:b|c',
      edge_kind: 'transitions_to' as const,
      to_type: 'dialogue_node' as const,
      to_slug: 'd',
      attrs: {},
    };
    const b = {
      from_type: 'dialogue_node' as const,
      from_slug: 'a',
      edge_kind: 'transitions_to' as const,
      to_type: 'dialogue_node' as const,
      to_slug: 'b|c:d',
      attrs: {},
    };
    expect(entityEdgeKey(a)).not.toBe(entityEdgeKey(b));
  });

  it('preserves own __proto__ attributes in canonicalized attrs', () => {
    const withProto = {
      from_type: 'scene_def' as const,
      from_slug: 's1',
      edge_kind: 'at_location' as const,
      to_type: 'location' as const,
      to_slug: 'l1',
      attrs: JSON.parse('{"__proto__": 1}') as Record<string, unknown>,
    };
    const empty = { ...withProto, attrs: {} };
    expect(entityEdgeKey(withProto)).not.toBe(entityEdgeKey(empty));
  });

  it('validates EntityEdgeRow shape and rejects unknown types/kinds', () => {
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
    expect(
      isValidEntityEdgeRow({
        from_type: 'bogus_type',
        from_slug: 'a',
        edge_kind: 'at_location',
        to_type: 'location',
        to_slug: 'd',
        attrs: {},
      }),
    ).toBe(false);
    expect(isValidEntityEdgeRow(null)).toBe(false);
  });
});
