// api/planning/src/compile/compile-living.ts
// #166: Compiles EventCard pools, Ending definitions, and Season definitions into a deterministic,
// content-hashed LivingCatalog. DB-free: reads from repository ports and ContentLookup.

import {
  endingToJSON,
  eventCardToJSON,
  seasonToJSON,
  sha256Hex,
  validateEnding,
  validateEventCard,
  validateSeason,
  type Ending,
  type EventCard,
  type Season,
  type ValidationIssue,
} from '@las-flores/api-contracts';
import type { EndingRepository, EventCardRepository, SeasonRepository } from '../canon/living-repository.js';
import {
  validateLivingContent,
  type LivingContentLookup,
  type LivingIssueCode,
} from '../validate/validate-living.js';

export const COMPILE_LIVING_ISSUE_CODES = {
  LIVING_CARD_CONTRACT_INVALID: 'LIVING_CARD_CONTRACT_INVALID',
  LIVING_ENDING_CONTRACT_INVALID: 'LIVING_ENDING_CONTRACT_INVALID',
  LIVING_SEASON_CONTRACT_INVALID: 'LIVING_SEASON_CONTRACT_INVALID',
  LIVING_FLAGS_UNVERIFIED: 'LIVING_FLAGS_UNVERIFIED',
} as const;

export type CompileLivingIssueCode =
  | LivingIssueCode
  | (typeof COMPILE_LIVING_ISSUE_CODES)[keyof typeof COMPILE_LIVING_ISSUE_CODES];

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
  issues: ValidationIssue<CompileLivingIssueCode>[];
  catalog?: LivingCatalog;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function validateContracts(
  cards: readonly EventCard[],
  endings: readonly Ending[],
  seasons: readonly Season[],
): ValidationIssue<CompileLivingIssueCode>[] {
  const issues: ValidationIssue<CompileLivingIssueCode>[] = [];
  cards.forEach((c, i) => {
    const res = validateEventCard(eventCardToJSON(c));
    for (const iss of res.issues) {
      issues.push({
        code: COMPILE_LIVING_ISSUE_CODES.LIVING_CARD_CONTRACT_INVALID,
        path: iss.path ? `cards[${i}].${iss.path}` : `cards[${i}]`,
        message: `${iss.code}: ${iss.message}`,
        severity: iss.severity,
      });
    }
  });
  endings.forEach((e, i) => {
    const res = validateEnding(endingToJSON(e));
    for (const iss of res.issues) {
      issues.push({
        code: COMPILE_LIVING_ISSUE_CODES.LIVING_ENDING_CONTRACT_INVALID,
        path: iss.path ? `endings[${i}].${iss.path}` : `endings[${i}]`,
        message: `${iss.code}: ${iss.message}`,
        severity: iss.severity,
      });
    }
  });
  seasons.forEach((s, i) => {
    const res = validateSeason(seasonToJSON(s));
    for (const iss of res.issues) {
      issues.push({
        code: COMPILE_LIVING_ISSUE_CODES.LIVING_SEASON_CONTRACT_INVALID,
        path: iss.path ? `seasons[${i}].${iss.path}` : `seasons[${i}]`,
        message: `${iss.code}: ${iss.message}`,
        severity: iss.severity,
      });
    }
  });
  return issues;
}

export async function compileLiving(deps: CompileLivingDeps): Promise<CompileLivingResult> {
  const [rawCards, rawEndings, rawSeasons] = await Promise.all([
    deps.cards.list(),
    deps.endings.list(),
    deps.seasons.list(),
  ]);

  const cards = [...rawCards].sort((a, b) => cmp(a.slug, b.slug));
  const endings = [...rawEndings].sort((a, b) => cmp(a.character, b.character) || cmp(a.id, b.id));
  const seasons = [...rawSeasons].sort((a, b) => cmp(a.slug, b.slug));

  const contractIssues = validateContracts(cards, endings, seasons);
  const validation = await validateLivingContent({ cards, endings, seasons }, deps.lookup);
  const issues: ValidationIssue<CompileLivingIssueCode>[] = [...contractIssues, ...validation.issues];

  if (!deps.lookup.flags) {
    issues.push({
      code: COMPILE_LIVING_ISSUE_CODES.LIVING_FLAGS_UNVERIFIED,
      path: '',
      message: 'lookup.flags is omitted; gate flag references were not verified',
      severity: 'hint',
    });
  }

  if (issues.some((i) => i.severity === 'error')) {
    return { ok: false, issues };
  }

  const canonical = JSON.stringify({
    cards: cards.map(eventCardToJSON),
    endings: endings.map(endingToJSON),
    seasons: seasons.map(seasonToJSON),
  });

  return {
    ok: true,
    issues,
    catalog: {
      cards,
      endings,
      seasons,
      content_hash: sha256Hex(canonical),
    },
  };
}
