// api/runtime/src/telemetry/metrics.ts
// SC-509: Runtime telemetry sink (DB-free, framework-free).
// Captures structured events and latency summaries (count, p50, p95, max).

export type RuntimeTelemetryEvent =
  | { type: 'scene_resolved'; gameId: string; sceneSlug: string; revisionId: string; durationMs: number }
  | { type: 'dialogue_resolved'; gameId: string; dialogueSlug: string; revisionId: string; durationMs: number }
  | { type: 'dialogue_choice_applied'; gameId: string; dialogueSlug: string; nodeId: string; choiceId: string; revisionId: string; durationMs: number }
  | { type: 'world_tick'; gameId: string; daysAdvanced: number; missedCommitments: number; durationMs: number }
  | { type: 'lookup_error'; code: string; revisionId: string; artifactType?: string; artifactName?: string };

export interface RuntimeTelemetry {
  record(event: RuntimeTelemetryEvent): void;
}

export const noopTelemetry: RuntimeTelemetry = {
  record() {
    // intentional no-op
  },
};

export interface LatencySummary {
  count: number;
  minMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

export function summarizeLatencies(values: readonly number[]): LatencySummary {
  if (values.length === 0) {
    return { count: 0, minMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  // Nearest-rank percentile: ceil(p * n) - 1 (clamped to [0, n - 1]).
  const at = (p: number) => sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
  return {
    count: sorted.length,
    minMs: sorted[0],
    p50Ms: at(50),
    p95Ms: at(95),
    maxMs: sorted[sorted.length - 1],
  };
}

export class InMemoryTelemetrySink implements RuntimeTelemetry {
  readonly events: RuntimeTelemetryEvent[] = [];

  record(event: RuntimeTelemetryEvent): void {
    this.events.push(event);
  }

  countByType(type: RuntimeTelemetryEvent['type']): number {
    return this.events.filter((e) => e.type === type).length;
  }

  latenciesFor(type: 'scene_resolved' | 'dialogue_resolved' | 'dialogue_choice_applied' | 'world_tick'): LatencySummary {
    const vals = this.events
      .filter((e): e is Extract<RuntimeTelemetryEvent, { durationMs: number }> => e.type === type)
      .map((e) => e.durationMs);
    return summarizeLatencies(vals);
  }

  clear(): void {
    this.events.length = 0;
  }
}
