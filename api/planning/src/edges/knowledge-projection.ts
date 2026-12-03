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
 * - Registry owners do not need redundant seed edges (checked directly by metagame checker).
 */
export function projectKnowsFactEdges(input: KnowledgeProjectionInput): KnowsFactEdgeRow[] {
  const registered = new Set(input.facts.map((f) => f.fact_id));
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
      if (!registered.has(fact_id)) continue;
      for (const character_id of recipients) {
        const key = `${character_id}|${fact_id}|${exposure.source_scene}|${exposure.story_beat ?? ''}`;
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
            ...(exposure.story_beat !== undefined ? { story_beat: exposure.story_beat } : {}),
          },
        });
      }
    }
  }

  return edges;
}
