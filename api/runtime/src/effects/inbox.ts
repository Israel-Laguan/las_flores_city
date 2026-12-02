// api/runtime/src/effects/inbox.ts
// #165: proactive inbox events + interrupt surfacing.
import type { InboxStore, NewInboxEvent, StoryThread, ThreadState } from './ports.js';

const NOTIFY: ThreadState[] = ['ESCALATING', 'CRITICAL', 'FAILED'];

/** One event per thread that moved INTO an escalation threshold state this tick (before -> after). */
export function threadEvents(before: StoryThread[], after: StoryThread[], today: number): NewInboxEvent[] {
  const prev = new Map(before.map((t) => [t.threadId, t.state]));
  return after
    .filter((t) => t.state !== prev.get(t.threadId) && NOTIFY.includes(t.state))
    // shortcut: threads carry no owning character column, so characterId falls back to metadata.characterId, then threadId.
    .map((t) => ({ gameId: t.gameId, characterId: typeof t.metadata.characterId === 'string' && t.metadata.characterId !== '' ? t.metadata.characterId : t.threadId, eventType: `thread_${t.state.toLowerCase()}`, payload: { threadId: t.threadId, clock: t.clock }, createdDay: today }));
}

/** Threads allowed to interrupt the player on wake / scene entry: can_interrupt and already ESCALATING+. */
export async function interruptingThreads(threads: Pick<{ listForGame(g: string): Promise<StoryThread[]> }, 'listForGame'>, gameId: string): Promise<StoryThread[]> {
  return (await threads.listForGame(gameId)).filter((t) => t.canInterrupt && NOTIFY.slice(0, 2).includes(t.state));
}

export const pendingEvents = (inbox: InboxStore, gameId: string) => inbox.listUnread(gameId);
