import { describe, expect, test } from '@jest/globals';
import { InMemoryTelemetrySink, summarizeLatencies } from './metrics.js';

describe('runtime telemetry (SC-509)', () => {
  test('records events, computes nearest-rank latency percentiles on unsorted input, and clears cleanly', () => {
    const sink = new InMemoryTelemetrySink();
    const samples = [20, 3, 15, 7, 1, 18, 9, 12, 4, 19, 6, 14, 2, 17, 10, 8, 13, 5, 16, 11];
    for (const durationMs of samples) {
      sink.record({ type: 'scene_resolved', gameId: 'g1', sceneSlug: 's1', revisionId: 'r1', durationMs });
    }
    sink.record({ type: 'lookup_error', code: 'revision_missing', revisionId: 'r9' });

    expect(sink.countByType('scene_resolved')).toBe(20);
    expect(sink.countByType('lookup_error')).toBe(1);
    expect(sink.latenciesFor('scene_resolved')).toEqual({
      count: 20,
      minMs: 1,
      p50Ms: 10,
      p95Ms: 19,
      maxMs: 20,
    });
    expect(summarizeLatencies([])).toEqual({ count: 0, minMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 });

    sink.clear();
    expect(sink.events).toEqual([]);
  });
});
