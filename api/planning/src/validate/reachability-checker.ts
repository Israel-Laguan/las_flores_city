// api/planning/src/validate/reachability-checker.ts
// SC-E7: Pure BFS graph reachability checker over projected EntityEdgeRow[].

import {
  createValidationResult,
  type EntityEdgeRow,
  type ValidationIssue,
  type ValidationResult,
} from '@las-flores/api-contracts';

export const REACHABILITY_ISSUE_CODES = {
  REACHABILITY_UNREACHABLE_NODE: 'REACHABILITY_UNREACHABLE_NODE',
  REACHABILITY_UNREACHABLE_DIALOGUE: 'REACHABILITY_UNREACHABLE_DIALOGUE',
} as const;

export type ReachabilityIssueCode = (typeof REACHABILITY_ISSUE_CODES)[keyof typeof REACHABILITY_ISSUE_CODES];

export interface GraphNodeRef {
  readonly type: string;
  readonly slug: string;
}

export interface ReachabilityResult {
  readonly reachable: ReadonlySet<string>;
  readonly depthByNode: ReadonlyMap<string, number>;
}

export interface ReachabilityCheckInput {
  readonly edges: readonly EntityEdgeRow[];
  /** Optional entry scene_def slugs; if provided, checks dialogue reachability from these scenes + their overlays. */
  readonly entryScenes?: readonly string[];
  /** When true, unreferenced dialogues are emitted as 'error' instead of 'warning'. */
  readonly strictDialogues?: boolean;
}

const nodeKey = (type: string, slug: string) => `${type}:${slug}`;

/**
 * Computes all nodes reachable from `roots` over `edges` (or an optional `allowedKinds` subset)
 * using cycle-safe BFS.
 */
export function computeReachableNodes(
  edges: readonly EntityEdgeRow[],
  roots: readonly GraphNodeRef[],
  options: { allowedKinds?: ReadonlySet<string>; maxDepth?: number } = {},
): ReachabilityResult {
  const maxDepth = options.maxDepth ?? 64;
  const adj = new Map<string, string[]>();

  for (const e of edges) {
    if (options.allowedKinds && !options.allowedKinds.has(e.edge_kind)) continue;
    const from = nodeKey(e.from_type, e.from_slug);
    const to = nodeKey(e.to_type, e.to_slug);
    const list = adj.get(from);
    if (list) list.push(to);
    else adj.set(from, [to]);
  }

  const reachable = new Set<string>();
  const depthByNode = new Map<string, number>();
  const queue: Array<{ key: string; depth: number }> = [];

  for (const r of roots) {
    const k = nodeKey(r.type, r.slug);
    if (reachable.has(k)) continue;
    reachable.add(k);
    depthByNode.set(k, 0);
    queue.push({ key: k, depth: 0 });
  }

  let head = 0;
  while (head < queue.length) {
    const { key, depth } = queue[head++];
    if (depth >= maxDepth) continue;
    for (const next of adj.get(key) ?? []) {
      if (reachable.has(next)) continue;
      reachable.add(next);
      depthByNode.set(next, depth + 1);
      queue.push({ key: next, depth: depth + 1 });
    }
  }

  return { reachable, depthByNode };
}

/**
 * Checks dialogue-node reachability from each dialogue's `starts_at` node (always error)
 * and optionally dialogue reachability from `entryScenes` (warning unless `strictDialogues`).
 */
export function checkGraphReachability(input: ReachabilityCheckInput): ValidationResult<ReachabilityIssueCode> {
  const issues: ValidationIssue<ReachabilityIssueCode>[] = [];

  const startsByDialogue = new Map<string, string>();
  const nodesByDialogue = new Map<string, string[]>();

  for (const e of input.edges) {
    if (e.from_type === 'dialogue' && e.edge_kind === 'starts_at' && e.to_type === 'dialogue_node') {
      startsByDialogue.set(e.from_slug, e.to_slug);
    } else if (e.from_type === 'dialogue' && e.edge_kind === 'has_node' && e.to_type === 'dialogue_node') {
      const list = nodesByDialogue.get(e.from_slug);
      if (list) list.push(e.to_slug);
      else nodesByDialogue.set(e.from_slug, [e.to_slug]);
    }
  }

  const transitionKinds = new Set(['transitions_to']);
  for (const [dlgSlug, startNodeSlug] of startsByDialogue.entries()) {
    const { reachable } = computeReachableNodes(
      input.edges,
      [{ type: 'dialogue_node', slug: startNodeSlug }],
      { allowedKinds: transitionKinds },
    );
    for (const nSlug of nodesByDialogue.get(dlgSlug) ?? []) {
      if (!reachable.has(nodeKey('dialogue_node', nSlug))) {
        issues.push({
          code: REACHABILITY_ISSUE_CODES.REACHABILITY_UNREACHABLE_NODE,
          path: `dialogue:${dlgSlug}.nodes.${nSlug}`,
          message: `dialogue node '${nSlug}' is unreachable from start node '${startNodeSlug}'`,
          severity: 'error',
        });
      }
    }
  }

  if (input.entryScenes && input.entryScenes.length > 0) {
    // Allow scene_def -> references_dialogue, and scene_def <- overlays_scene -> references_dialogue.
    const sceneGraphEdges: EntityEdgeRow[] = [...input.edges];
    for (const e of input.edges) {
      if (e.edge_kind === 'overlays_scene' && e.from_type === 'scene_overlay' && e.to_type === 'scene_def') {
        sceneGraphEdges.push({
          from_type: 'scene_def',
          from_slug: e.to_slug,
          edge_kind: 'has_overlay',
          to_type: 'scene_overlay',
          to_slug: e.from_slug,
          attrs: e.attrs,
        });
      }
    }
    const { reachable } = computeReachableNodes(
      sceneGraphEdges,
      input.entryScenes.map((slug) => ({ type: 'scene_def', slug })),
      { allowedKinds: new Set(['references_dialogue', 'has_overlay']) },
    );
    for (const dlgSlug of startsByDialogue.keys()) {
      if (!reachable.has(nodeKey('dialogue', dlgSlug))) {
        issues.push({
          code: REACHABILITY_ISSUE_CODES.REACHABILITY_UNREACHABLE_DIALOGUE,
          path: `dialogue:${dlgSlug}`,
          message: `dialogue '${dlgSlug}' is not reachable from any entry scene`,
          severity: input.strictDialogues ? 'error' : 'warning',
        });
      }
    }
  }

  return createValidationResult(issues);
}
