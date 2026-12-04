// api/contracts/src/asset/fallback.ts
// SC-807: explicit ordered fallback chain. Expression degrades FIRST (same look, `default`
// variant), then the look degrades (`default` look, requested then `default` variant). Each
// degraded result carries a signal so the compile coverage report can count degradations.

import { BASE_LOOK, BASE_VARIANT, type Look } from './look.js';

export interface LookRequest {
  look: string;
  variant: string;
}

export type FallbackStep = 'exact' | 'expression_degraded' | 'look_degraded';

export interface FallbackResolution {
  /** Resolved (look, variant), or null when nothing in the chain exists. */
  resolved: LookRequest | null;
  /** `exact` = no signal; `expression_degraded`/`look_degraded` are degrade signals; `missing` = nothing found. */
  step: FallbackStep | 'missing';
}

/** Ordered candidates for a request, each tagged with the signal it would emit. */
export function fallbackChain(req: LookRequest): Array<LookRequest & { step: FallbackStep }> {
  const chain: Array<LookRequest & { step: FallbackStep }> = [{ ...req, step: 'exact' }];
  if (req.variant !== BASE_VARIANT) chain.push({ look: req.look, variant: BASE_VARIANT, step: 'expression_degraded' });
  if (req.look !== BASE_LOOK) {
    chain.push({ look: BASE_LOOK, variant: req.variant, step: 'look_degraded' });
    if (req.variant !== BASE_VARIANT) chain.push({ look: BASE_LOOK, variant: BASE_VARIANT, step: 'look_degraded' });
  }
  return chain;
}

/** Resolves a request against one owner's looks, first chain hit wins. */
export function resolveLookVariant(looks: ReadonlyArray<Look>, req: LookRequest): FallbackResolution {
  for (const c of fallbackChain(req)) {
    if (looks.some((l) => l.look === c.look && l.variants.some((v) => v.variant === c.variant))) {
      return { resolved: { look: c.look, variant: c.variant }, step: c.step };
    }
  }
  return { resolved: null, step: 'missing' };
}
