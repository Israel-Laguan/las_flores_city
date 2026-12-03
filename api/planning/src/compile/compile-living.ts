// api/planning/src/compile/compile-living.ts
// #166: Compiles EventCard pools, Ending definitions, and Season definitions into a deterministic,
// content-hashed LivingCatalog. DB-free: reads from repository ports and ContentLookup.

import {
  endingToJSON,
  eventCardToJSON,
  seasonToJSON,
  sha256Hex,
  type Ending,
  type EventCard,
  type Season,
} from '@las-flores/api-contracts';
import type { EndingRepository, EventCardRepository, SeasonRepository } from '../canon/living-repository.js';
import {
  validateLivingContent,
  type LivingContentLookup,
  type LivingIssue,
} from '../validate/validate-living.js';

export interface LivingCatalog {
  cards: EventCard[];
  endings: Ending[];
  seasons: Season[];
  content_hash: string;
}

export interface CompileLivingDeps {
  cards: EventCardRepository;
  endings: EndingRepository;
  seasons: SeasonRepository;
  lookup: LivingContentLookup;
}

export interface CompileLivingResult {
  ok: boolean;
  issues: LivingIssue[];
  catalog?: LivingCatalog;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export async function compileLiving(deps: CompileLivingDeps): Promise<CompileLivingResult> {
  const [rawCards, rawEndings, rawSeasons] = await Promise.all([
    deps.cards.list(),
    deps.endings.list(),
    deps.seasons.list(),
  ]);

  const cards = [...rawCards].sort((a, b) => cmp(a.slug, b.slug));
  const endings = [...rawEndings].sort((a, b) => cmp(a.character, b.character) || cmp(a.id, b.id));
  const seasons = [...rawSeasons].sort((a, b) => cmp(a.slug, b.slug));

  const validation = await validateLivingContent({ cards, endings, seasons }, deps.lookup);
  if (!validation.valid) {
    return { ok: false, issues: validation.issues };
  }

  const canonical = JSON.stringify({
    cards: cards.map(eventCardToJSON),
    endings: endings.map(endingToJSON),
    seasons: seasons.map(seasonToJSON),
  });

  return {
    ok: true,
    issues: validation.issues,
    catalog: {
      cards,
      endings,
      seasons,
      content_hash: sha256Hex(canonical),
    },
  };
}
