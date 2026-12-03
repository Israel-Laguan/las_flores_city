// api/planning/src/edges/knowledge-projection.ts
// SC-1002: Explicit-only knows_fact edge projection (per SC-S8 spike verdict).

import {
  PLAYER_CHARACTER_ID,
  type FactDef,
  type FactExposure,
  type KnowsFactEdgeRow,
} from '@las-flores/api-contracts';

export interface KnowledgeProjectionInput {
  readonly facts: readonly FactDef[];
  readonly exposures: ReadonlyArray<{
    readonly exposure: FactExposure;
    readonly sceneCast?: readonly string[];
  }>;
}

/**
 * Projects explicit FactExposure entries into `knows_fact` edge rows.
 * - `is_thought_only` exposures never create edges.
 * - Default audience is `sceneCast` + `player`, minus `excluded`.
 * - Inherits `FactDef.story_beat` floor when `exposure.story_beat` is omitted.
 */
export function projectKnowsFactEdges(input: KnowledgeProjectionInput): KnowsFactEdgeRow[] {
  const factById = new Map(input.facts.map((f) => [f.fact_id, f]));
  const edges: KnowsFactEdgeRow[] = [];
  const seen = new Set<string>();

  for (const { exposure, sceneCast = [] } of input.exposures) {
    if (exposure.is_thought_only) continue;

    const excluded = new Set(exposure.excluded ?? []);
    const baseAudience =
      exposure.audience === undefined || exposure.audience === 'scene'
        ? [...sceneCast, PLAYER_CHARACTER_ID]
        : [...exposure.audience];

    const recipients = [...new Set(baseAudience)].filter((id) => !excluded.has(id));
    const acquired_via = exposure.acquired_via ?? 'witnessed';

    for (const fact_id of exposure.fact_refs) {
      const fact = factById.get(fact_id);
      if (!fact) continue;
      const effectiveBeat = exposure.story_beat ?? fact.story_beat;
      for (const character_id of recipients) {
        const key = `${character_id}|${fact_id}|${exposure.source_scene}|${effectiveBeat ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({
          from_type: 'character',
          from_slug: character_id,
          edge_kind: 'knows_fact',
          to_type: 'fact',
          to_slug: fact_id,
          attrs: {
            source_scene: exposure.source_scene,
            acquired_via,
            ...(effectiveBeat !== undefined ? { story_beat: effectiveBeat } : {}),
          },
        });
      }
    }
  }

  return edges;
}
