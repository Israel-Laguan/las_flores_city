import { describe, expect, test } from '@jest/globals';
import { InMemoryTelemetrySink, summarizeLatencies } from './metrics.js';

describe('runtime telemetry (SC-509)', () => {
  test('records events, computes latency percentiles, and clears cleanly', () => {
    const sink = new InMemoryTelemetrySink();
    sink.record({ type: 'scene_resolved', gameId: 'g1', sceneSlug: 's1', revisionId: 'r1', durationMs: 1.5 });
    sink.record({ type: 'scene_resolved', gameId: 'g1', sceneSlug: 's2', revisionId: 'r1', durationMs: 4.5 });
    sink.record({ type: 'lookup_error', code: 'revision_missing', revisionId: 'r9' });

    expect(sink.countByType('scene_resolved')).toBe(2);
    expect(sink.countByType('lookup_error')).toBe(1);
    expect(sink.latenciesFor('scene_resolved')).toEqual({
      count: 2,
      minMs: 1.5,
      p50Ms: 4.5,
      p95Ms: 4.5,
      maxMs: 4.5,
    });
    expect(summarizeLatencies([])).toEqual({ count: 0, minMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 });

    sink.clear();
    expect(sink.events).toEqual([]);
  });
});
