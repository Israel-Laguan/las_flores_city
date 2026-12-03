import type { DiscoveredEndingDTO } from '../utils/runtimeApi';
import {
  BASE_ENDING_CATALOG,
  ENDING_KINDS,
  SEASON_LENGTH_DAYS,
  type CodexCatalogEntry,
  type EndingKind,
} from './endingCatalog';

export interface CodexEntryView {
  endingId: string;
  characterId: string;
  title: string;
  kind: EndingKind;
  unlocked: boolean;
  firstUnlockedAt?: string;
}

export interface CodexSummary {
  discoveredCount: number;
  totalCount: number;
  completionPercent: number;
  entries: CodexEntryView[];
  countsByKind: Record<EndingKind, { discovered: number; total: number }>;
}

function inferKindFromId(endingId: string): EndingKind {
  const lower = endingId.toLowerCase();
  if (lower.includes('lover') || lower.includes('romance')) return 'romance';
  if (lower.includes('rival')) return 'rival';
  if (lower.includes('distant') || lower.includes('wrong_time')) return 'distant';
  if (lower.includes('broken') || lower.includes('beyond_repair')) return 'beyond_repair';
  return 'friend';
}

export function buildCodexSummary(
  discovered: readonly DiscoveredEndingDTO[],
  catalog: readonly CodexCatalogEntry[] = BASE_ENDING_CATALOG,
): CodexSummary {
  const unlockedMap = new Map<string, DiscoveredEndingDTO>();
  for (const item of discovered) {
    unlockedMap.set(item.endingId, item);
  }

  const seenIds = new Set<string>();
  const entries: CodexEntryView[] = catalog.map((item) => {
    seenIds.add(item.endingId);
    const found = unlockedMap.get(item.endingId);
    return {
      endingId: item.endingId,
      characterId: item.characterId,
      title: item.title,
      kind: item.kind,
      unlocked: Boolean(found),
      firstUnlockedAt: found?.firstUnlockedAt,
    };
  });

  for (const item of discovered) {
    if (seenIds.has(item.endingId)) continue;
    entries.push({
      endingId: item.endingId,
      characterId: item.characterId,
      title: item.endingId.replace(/_/g, ' '),
      kind: inferKindFromId(item.endingId),
      unlocked: true,
      firstUnlockedAt: item.firstUnlockedAt,
    });
  }

  const countsByKind = {} as Record<EndingKind, { discovered: number; total: number }>;
  for (const kind of ENDING_KINDS) {
    countsByKind[kind] = { discovered: 0, total: 0 };
  }
  for (const entry of entries) {
    countsByKind[entry.kind].total += 1;
    if (entry.unlocked) countsByKind[entry.kind].discovered += 1;
  }

  const discoveredCount = entries.filter((e) => e.unlocked).length;
  const totalCount = entries.length;
  const completionPercent = totalCount === 0 ? 0 : Math.round((discoveredCount / totalCount) * 100);

  return { discoveredCount, totalCount, completionPercent, entries, countsByKind };
}

export function filterCodexEntries(
  entries: readonly CodexEntryView[],
  filter: EndingKind | 'all',
): CodexEntryView[] {
  if (filter === 'all') return [...entries];
  return entries.filter((e) => e.kind === filter);
}

export function formatSeasonClock(currentDay = 1, totalDays: number = SEASON_LENGTH_DAYS): string {
  const clamped = Math.min(totalDays, Math.max(1, Math.trunc(currentDay)));
  return `DAY ${clamped} / ${totalDays}`;
}
