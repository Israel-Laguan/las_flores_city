// api/contracts/src/rfc/dialogue-variant-key.ts
// #172 RFC (System A — Default Answer Generation):
// 5-tier × active-axis bucketing + cast-aware contextual variant key builder.
// Pure data + deterministic key derivation; no runtime or DB dependencies.

import {
  RELATIONSHIP_AXES,
  RELATIONSHIP_AXIS_RANGES,
  type RelationshipAxis,
} from '../gate/relationship-gate.js';

export const AXIS_TIER_COUNT = 5 as const;
export type AxisTier = 0 | 1 | 2 | 3 | 4;

export type VariantCharacterTier = 'named' | 'generic';

export interface DialogueVariantContextualInput {
  timeOfDay?: string;
  gender?: string;
  ageBracket?: string;
}

export interface DialogueVariantKeyInput {
  status: string;
  /** Node-declared axes in play (e.g. ['debt', 'familiarity']). Undeclared axes collapse to '*'. */
  activeAxes: readonly RelationshipAxis[];
  /** Current axis values; missing axes default to 0. */
  axisValues: Partial<Record<RelationshipAxis, number>>;
  tier?: VariantCharacterTier;
  /** Required when contextual tags are supplied for a `named` tier unless `castNeutral` is true. */
  castKey?: string;
  castNeutral?: boolean;
  contextual?: DialogueVariantContextualInput;
}

export class CastAwareVariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CastAwareVariantError';
  }
}

/**
 * Quantizes an axis value into 5 uniform buckets [0..4] using `RELATIONSHIP_AXIS_RANGES`.
 * Handles both signed (-100..100) and unsigned (0..100) axes.
 */
export function quantizeAxisTier(axis: RelationshipAxis, value: number): AxisTier {
  const { min, max } = RELATIONSHIP_AXIS_RANGES[axis];
  if (Number.isNaN(value)) return 0;
  const clamped = Math.min(max, Math.max(min, value));
  const ratio = (clamped - min) / (max - min);
  const tier = Math.min(AXIS_TIER_COUNT - 1, Math.floor(ratio * AXIS_TIER_COUNT));
  return tier as AxisTier;
}

/**
 * Builds a deterministic cache key for System A dialogue variants.
 * Enforces the #172 cast-aware chunk contract: `named` contextual variants must
 * carry either an explicit `castKey` or `castNeutral: true` so cache keys never collide
 * across different cast assignments.
 */
export function buildDialogueVariantKey(input: DialogueVariantKeyInput): string {
  const status = input.status.trim().toLowerCase();
  if (!status) {
    throw new CastAwareVariantError('status must be a non-empty string');
  }

  const activeSet = new Set<RelationshipAxis>(input.activeAxes);
  const axisSegments = RELATIONSHIP_AXES.map((axis) => {
    if (!activeSet.has(axis)) return `${axis}:*`;
    const tier = quantizeAxisTier(axis, input.axisValues[axis] ?? 0);
    return `${axis}:${tier}`;
  });

  const ctx = input.contextual;
  const ctxEntries = ctx
    ? (Object.entries(ctx) as Array<[string, string | undefined]>)
        .filter(([, v]) => typeof v === 'string' && v.trim() !== '')
        .sort(([a], [b]) => a.localeCompare(b))
    : [];

  const normalizedCastKey = typeof input.castKey === 'string' ? input.castKey.trim() : '';

  if (ctxEntries.length > 0 && input.tier === 'generic') {
    throw new CastAwareVariantError('generic tier does not support contextual variants');
  }
  if (ctxEntries.length > 0 && input.tier === 'named' && !normalizedCastKey && !input.castNeutral) {
    throw new CastAwareVariantError(
      'named contextual variant requires an explicit castKey or castNeutral: true',
    );
  }

  const enc = (s: string) => encodeURIComponent(s);
  const parts = [`s=${enc(status)}`, `a=[${axisSegments.join(',')}]`];
  if (input.tier) parts.push(`t=${input.tier}`);
  if (normalizedCastKey) parts.push(`c=${enc(normalizedCastKey)}`);
  else if (input.castNeutral) parts.push('c=neutral');
  if (ctxEntries.length > 0) {
    parts.push(`ctx=[${ctxEntries.map(([k, v]) => `${enc(k)}:${enc(v!.trim().toLowerCase())}`).join(',')}]`);
  }
  return parts.join('|');
}
