// api/runtime/src/resolve/precedence.ts
// #166: Next-beat resolution precedence:
// urgent thread interruption > authored act > posture EventCard > hangout.

import type { EventCard, FlagSet, GateTimeOfDay } from '@las-flores/api-contracts';
import { interruptingThreads } from '../effects/inbox.js';
import type { Relationship, StoryThread, StoryThreadStore } from '../effects/ports.js';
import { pickEventCard } from './event-card.js';

export type Beat =
  | { kind: 'thread_interrupt'; thread: StoryThread }
  | { kind: 'authored_act'; sceneSlug: string }
  | { kind: 'event_card'; card: EventCard }
  | { kind: 'hangout' };

export interface ResolveNextBeatInput {
  gameId: string;
  day: number;
  timeOfDay: GateTimeOfDay;
  characterId?: string;
  relationship?: Relationship;
  flags: FlagSet;
  threads: Pick<StoryThreadStore, 'listForGame'>;
  authoredActSceneSlug?: string;
  cards?: readonly EventCard[];
  lastPlayedDayByCard?: ReadonlyMap<string, number>;
  hangoutAllowedStatuses?: readonly string[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export async function resolveNextBeat(input: ResolveNextBeatInput): Promise<Beat | undefined> {
  const interrupts = await interruptingThreads(input.threads, input.gameId);
  if (interrupts.length > 0) {
    const sorted = [...interrupts].sort((a, b) => b.clock - a.clock || cmp(a.threadId, b.threadId));
    return { kind: 'thread_interrupt', thread: sorted[0]! };
  }

  if (input.authoredActSceneSlug !== undefined && input.authoredActSceneSlug !== '') {
    return { kind: 'authored_act', sceneSlug: input.authoredActSceneSlug };
  }

  if (input.relationship && input.cards && input.cards.length > 0) {
    const card = pickEventCard(input.cards, {
      gameId: input.gameId,
      day: input.day,
      characterId: input.characterId,
      relationship: input.relationship,
      timeOfDay: input.timeOfDay,
      flags: input.flags,
      lastPlayedDayByCard: input.lastPlayedDayByCard,
    });
    if (card) return { kind: 'event_card', card };
  }

  const hangoutRecorded = input.relationship?.flags.hangout;
  const hangoutDoneToday =
    typeof hangoutRecorded === 'object' &&
    hangoutRecorded !== null &&
    (hangoutRecorded as { day?: unknown }).day === input.day;

  if (input.relationship && !hangoutDoneToday) {
    if (
      input.hangoutAllowedStatuses === undefined ||
      input.hangoutAllowedStatuses.includes(input.relationship.status)
    ) {
      return { kind: 'hangout' };
    }
  }

  return undefined;
}
