// api/planning/src/validate/tb-cost-checker.ts
// SC-1006 (deterministic TB-cost linter) + SC-1007 (optional hint-only LLM assist port).

import {
  createValidationResult,
  type DialogueDef,
  type ValidationIssue,
  type ValidationResult,
} from '@las-flores/api-contracts';

export const TB_MINUTES = 30;
const MAX_WALK_VISITS = 5000;

export const TB_COST_ISSUE_CODES = {
  TB_COST_INVALID: 'TB_COST_INVALID',
  TB_PROSE_MISMATCH: 'TB_PROSE_MISMATCH',
  TB_PROSE_LLM_HINT: 'TB_PROSE_LLM_HINT',
  TB_WALK_TRUNCATED: 'TB_WALK_TRUNCATED',
} as const;

export type TbCostIssueCode = (typeof TB_COST_ISSUE_CODES)[keyof typeof TB_COST_ISSUE_CODES];

/** Optional SC-1007 cheap-model assist port. Hint-only; failures degrade gracefully. */
export interface TimeProseAssistPort {
  extractElapsedMinutes(prose: string): Promise<number | null>;
}

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, ten: 10, fifteen: 15, twenty: 20, thirty: 30,
};
const UNIT_MINUTES: Record<string, number> = {
  minute: 1, minutes: 1, hour: 60, hours: 60, day: 1440, days: 1440,
};

/** Extracts deterministic numeric elapsed duration in minutes from prose (SC-S10 baseline). */
export function extractProseDurationMinutes(prose: string): number | null {
  if (
    /\b(give me|in|within)\s+(\d+|a|an|one|two|three|four|five|ten|fifteen|twenty|thirty)\s+(minutes?|hours?|days?|weeks?|months?)\b/i.test(
      prose,
    ) ||
    /\bweeks?|months?\b/i.test(prose)
  ) {
    return null;
  }
  const m = prose.match(
    /\b(\d+|a|an|one|two|three|four|five|ten|fifteen|twenty|thirty)\s+(minutes?|hours?|days?)\b(?!\s*(?:\.|,)?\s*(?:ago|from now))/i,
  );
  if (m) {
    const qty = /^\d+$/.test(m[1]) ? Number(m[1]) : NUMBER_WORDS[m[1].toLowerCase()];
    const unit = UNIT_MINUTES[m[2].toLowerCase()];
    if (qty !== undefined && unit !== undefined) return qty * unit;
  }
  if (/\bnext morning\b/i.test(prose)) return 720;
  return null;
}

function isDivergent(claimedMinutes: number, tbCost: number): boolean {
  const tbMinutes = tbCost * TB_MINUTES;
  if (tbMinutes === 0) return claimedMinutes >= TB_MINUTES;
  return claimedMinutes > tbMinutes * 2 || claimedMinutes < tbMinutes / 2;
}

/** Checks dialogue TB costs along paths and compares prose duration claims against TB sum. */
export async function checkDialogueTbCost(
  dialogue: DialogueDef,
  options?: { assist?: TimeProseAssistPort },
): Promise<ValidationResult<TbCostIssueCode>> {
  const issues: ValidationIssue<TbCostIssueCode>[] = [];
  if (!dialogue || typeof dialogue.nodes !== 'object' || dialogue.nodes === null) {
    return createValidationResult(issues);
  }

  const visitedStates = new Set<string>();
  const reportedIssues = new Set<string>();
  let walkVisits = 0;
  let limitHit = false;

  const walk = async (nodeId: string, pathTb: number, depth: number, inPath: Set<string>): Promise<boolean> => {
    if (++walkVisits > MAX_WALK_VISITS) {
      if (!limitHit) {
        limitHit = true;
        issues.push({
          code: TB_COST_ISSUE_CODES.TB_WALK_TRUNCATED,
          path: 'nodes',
          message: `dialogue TB traversal truncated after ${MAX_WALK_VISITS} node visits`,
          severity: 'warning',
        });
      }
      return true;
    }
    const stateKey = `${nodeId}:${pathTb}`;
    if (inPath.has(nodeId)) return true; // cycle-truncated
    if (visitedStates.has(stateKey)) return false;
    const node = dialogue.nodes[nodeId];
    if (!node) {
      visitedStates.add(stateKey);
      return false;
    }

    if (depth > 0 && typeof node.text === 'string') {
      const claimed = extractProseDurationMinutes(node.text);
      if (claimed !== null && isDivergent(claimed, pathTb)) {
        const key = `${TB_COST_ISSUE_CODES.TB_PROSE_MISMATCH}:${nodeId}:${pathTb}`;
        if (!reportedIssues.has(key)) {
          reportedIssues.add(key);
          issues.push({
            code: TB_COST_ISSUE_CODES.TB_PROSE_MISMATCH,
            path: `nodes.${nodeId}.text`,
            message: `prose claims ~${claimed}m elapsed, but path TB cost is ${pathTb} (${pathTb * TB_MINUTES}m)`,
            severity: 'warning',
          });
        }
      } else if (claimed === null && options?.assist) {
        try {
          const llmMinutes = await options.assist.extractElapsedMinutes(node.text);
          if (typeof llmMinutes === 'number' && Number.isFinite(llmMinutes) && isDivergent(llmMinutes, pathTb)) {
            const key = `${TB_COST_ISSUE_CODES.TB_PROSE_LLM_HINT}:${nodeId}:${pathTb}`;
            if (!reportedIssues.has(key)) {
              reportedIssues.add(key);
              issues.push({
                code: TB_COST_ISSUE_CODES.TB_PROSE_LLM_HINT,
                path: `nodes.${nodeId}.text`,
                message: `assist suggests ~${llmMinutes}m elapsed vs ${pathTb} TB (${pathTb * TB_MINUTES}m)`,
                severity: 'hint',
              });
            }
          }
        } catch {
          // SC-1007 / R14: degrade gracefully on assist failure.
        }
      }
    }

    inPath.add(nodeId);
    let truncated = false;
    for (const choice of Array.isArray(node.choices) ? node.choices : []) {
      const cost = choice.time_block_cost ?? 0;
      if (!Number.isInteger(cost) || cost < 0) {
        const key = `${TB_COST_ISSUE_CODES.TB_COST_INVALID}:${nodeId}:${choice.id}`;
        if (!reportedIssues.has(key)) {
          reportedIssues.add(key);
          issues.push({
            code: TB_COST_ISSUE_CODES.TB_COST_INVALID,
            path: `nodes.${nodeId}.choices.${choice.id}.time_block_cost`,
            message: `time_block_cost must be a non-negative integer, got ${String(choice.time_block_cost)}`,
            severity: 'error',
          });
        }
        continue;
      }
      if (await walk(choice.next_node_id, pathTb + cost, depth + 1, inPath)) {
        truncated = true;
      }
    }
    inPath.delete(nodeId);
    if (!truncated) visitedStates.add(stateKey);
    return truncated;
  };

  await walk(dialogue.start_node_id, 0, 0, new Set());
  return createValidationResult(issues);
}
