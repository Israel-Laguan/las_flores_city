// api/runtime/src/resolve/endings.ts
// #166: Season Ending evaluation and player-scoped Ending Codex persistence.

import {
  evaluateRelationshipGate,
  type Ending,
  type FlagSet,
  type GateTimeOfDay,
  type Season,
} from '@las-flores/api-contracts';
import type { Relationship } from '../effects/ports.js';
import { relationshipSnapshot } from '../effects/relationship-delta.js';
import type { DiscoveredEndingRepository } from '../state/ports.js';

/** Pure evaluation of which Endings are unlocked for a relationship on `day`. */
export function evaluateEndings(
  endings: readonly Ending[],
  rel: Relationship,
  flags: FlagSet,
  day: number,
  season?: Season,
  timeOfDay: GateTimeOfDay = 'day',
): Ending[] {
  if (season !== undefined && day < season.length_days) return [];
  return endings.filter((ending) => {
    if (ending.character !== rel.characterId) return false;
    if (ending.season !== undefined && ending.season !== season?.slug) return false;
    return evaluateRelationshipGate(ending.gate, relationshipSnapshot(rel), timeOfDay, flags);
  });
}

/** Evaluates endings and persists newly discovered ones in the player's Ending Codex. */
export async function discoverEndings(
  deps: { endings: Pick<DiscoveredEndingRepository, 'unlock'> },
  input: {
    playerId: string;
    endings: readonly Ending[];
    relationship: Relationship;
    flags: FlagSet;
    day: number;
    season?: Season;
    timeOfDay?: GateTimeOfDay;
  },
): Promise<Ending[]> {
  const met = evaluateEndings(
    input.endings,
    input.relationship,
    input.flags,
    input.day,
    input.season,
    input.timeOfDay,
  );
  const newlyUnlocked: Ending[] = [];
  for (const ending of met) {
    const inserted = await deps.endings.unlock(input.playerId, ending.character, ending.id);
    if (inserted) newlyUnlocked.push(ending);
  }
  return newlyUnlocked;
}
