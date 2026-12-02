import { describe, expect, test } from '@jest/globals';
import { runServingBenchmark } from './serving-benchmark.js';

describe('serving benchmark (SC-508)', () => {
  test('measures scene, dialogue, and choice latencies across iterations', async () => {
    const res = await runServingBenchmark({ warmup: 2, iterations: 10 });
    expect(res.iterations).toBe(10);
    expect(res.sceneResolve.count).toBe(10);
    expect(res.dialogueResolve.count).toBe(10);
    expect(res.dialogueChoice.count).toBe(10);
    expect(res.telemetryCount).toBe(30);
    expect(res.sceneResolve.minMs).toBeLessThanOrEqual(res.sceneResolve.p50Ms);
    expect(res.sceneResolve.p50Ms).toBeLessThanOrEqual(res.sceneResolve.p95Ms);
    expect(res.sceneResolve.p95Ms).toBeLessThanOrEqual(res.sceneResolve.maxMs);
  });
});
