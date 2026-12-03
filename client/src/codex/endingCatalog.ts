export const SEASON_LENGTH_DAYS = 30 as const;

export const ENDING_KINDS = [
  'romance',
  'friend',
  'rival',
  'distant',
  'beyond_repair',
] as const;

export type EndingKind = (typeof ENDING_KINDS)[number];

export interface EndingKindMeta {
  kind: EndingKind;
  label: string;
  description: string;
}

export const ENDING_KIND_META: Record<EndingKind, EndingKindMeta> = {
  romance: {
    kind: 'romance',
    label: 'Lover',
    description: 'Deep romantic commitment forged before the program ended.',
  },
  friend: {
    kind: 'friend',
    label: 'Friend',
    description: 'Trusted bond built on loyalty and shared survival.',
  },
  rival: {
    kind: 'rival',
    label: 'Rival',
    description: 'Sharp-edged respect across opposing lines in Las Flores.',
  },
  distant: {
    kind: 'distant',
    label: 'Distant',
    description: 'Paths drifted apart as the 30-day window closed.',
  },
  beyond_repair: {
    kind: 'beyond_repair',
    label: 'Beyond Repair',
    description: 'Fractured trust that could not be mended in time.',
  },
};

export interface CodexCatalogEntry {
  endingId: string;
  characterId: string;
  title: string;
  kind: EndingKind;
  season: string;
}

export const BASE_ENDING_CATALOG: readonly CodexCatalogEntry[] = [
  { endingId: 'elena_lover', characterId: 'elena', title: 'Neon Vows', kind: 'romance', season: 'urban_experience_s1' },
  { endingId: 'elena_friend', characterId: 'elena', title: 'Signal Keepers', kind: 'friend', season: 'urban_experience_s1' },
  { endingId: 'elena_rival', characterId: 'elena', title: 'Static Across the Wire', kind: 'rival', season: 'urban_experience_s1' },
  { endingId: 'elena_distant', characterId: 'elena', title: 'Right Person, Wrong Time', kind: 'distant', season: 'urban_experience_s1' },
  { endingId: 'elena_broken', characterId: 'elena', title: 'Burned Frequency', kind: 'beyond_repair', season: 'urban_experience_s1' },
];
