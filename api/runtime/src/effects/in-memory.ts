// api/runtime/src/effects/in-memory.ts
// #165: in-memory world stores for unit tests; same semantics as the Pg adapter (copies in/out).
import type {
  Commitment, InboxEvent, InboxStore, NewInboxEvent, CommitmentStore, Relationship, RelationshipStore,
  StoryThread, StoryThreadStore, WorldClock, WorldClockRepository, WorldPorts, CommitmentStatus,
} from './ports.js';

const copy = <T>(v: T): T => structuredClone(v);

export class InMemoryWorldClock implements WorldClockRepository {
  private clocks = new Map<string, WorldClock>();
  async get(gameId: string): Promise<WorldClock> { return copy(this.clocks.get(gameId) ?? { day: 1, timeBlocks: 0 }); }
  async set(gameId: string, clock: WorldClock): Promise<void> { this.clocks.set(gameId, copy(clock)); }
}

export class InMemoryRelationshipStore implements RelationshipStore {
  private rows = new Map<string, Relationship>();
  async listForGame(gameId: string): Promise<Relationship[]> { return [...this.rows.values()].filter((r) => r.gameId === gameId).map(copy); }
  async put(r: Relationship): Promise<void> { this.rows.set(`${r.gameId}|${r.characterId}`, copy(r)); }
}

export class InMemoryStoryThreadStore implements StoryThreadStore {
  private rows = new Map<string, StoryThread>();
  async listForGame(gameId: string): Promise<StoryThread[]> { return [...this.rows.values()].filter((t) => t.gameId === gameId).sort((a, b) => (a.threadId < b.threadId ? -1 : a.threadId > b.threadId ? 1 : 0)).map(copy); }
  async put(t: StoryThread): Promise<void> { this.rows.set(`${t.gameId}|${t.threadId}`, copy(t)); }
}

export class InMemoryCommitmentStore implements CommitmentStore {
  private rows = new Map<string, Commitment>();
  async add(c: Commitment): Promise<void> { this.rows.set(`${c.gameId}|${c.commitmentId}`, copy(c)); }
  async listPending(gameId: string): Promise<Commitment[]> { return [...this.rows.values()].filter((c) => c.gameId === gameId && c.status === 'PENDING').sort((a, b) => a.deadlineDay - b.deadlineDay || (a.commitmentId < b.commitmentId ? -1 : a.commitmentId > b.commitmentId ? 1 : 0)).map(copy); }
  async resolve(gameId: string, commitmentId: string, status: Exclude<CommitmentStatus, 'PENDING'>): Promise<boolean> {
    const c = this.rows.get(`${gameId}|${commitmentId}`);
    if (c === undefined || c.status !== 'PENDING') return false;
    c.status = status;
    return true;
  }
}

export class InMemoryInboxStore implements InboxStore {
  private rows: InboxEvent[] = [];
  async add(e: NewInboxEvent): Promise<void> { this.rows.push({ ...copy(e), eventId: String(this.rows.length + 1), unread: true }); }
  async listUnread(gameId: string): Promise<InboxEvent[]> { return this.rows.filter((e) => e.gameId === gameId && e.unread).map(copy); }
}

export function inMemoryWorld(): WorldPorts & { commitments: InMemoryCommitmentStore } {
  return {
    clock: new InMemoryWorldClock(), relationships: new InMemoryRelationshipStore(), threads: new InMemoryStoryThreadStore(),
    commitments: new InMemoryCommitmentStore(), inbox: new InMemoryInboxStore(),
  };
}
