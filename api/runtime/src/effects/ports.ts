// api/runtime/src/effects/ports.ts
// #165: ports for the World Tick. DB-free; the Pg adapter lives in db/ (PgWorldStateAdapter).
// Types mirror db/src/runtime/PgSimulationRepositories.ts structurally (runtime cannot import db).

export type ThreadState = 'DORMANT' | 'ACTIVE' | 'ESCALATING' | 'CRITICAL' | 'RESOLVED' | 'FAILED';
export type CommitmentStatus = 'PENDING' | 'MET' | 'MISSED' | 'CANCELLED';

export interface WorldClock { day: number; timeBlocks: number }

export interface Relationship {
  gameId: string; characterId: string;
  trust: number; familiarity: number; alignment: number; tension: number; debt: number; visibility: number;
  status: string; posture: string | null; dailyVibe: string | null;
  memory: unknown[]; flags: Record<string, unknown>;
  lastEncounterDay: number | null; lastDecayDay: number | null;
}
export interface StoryThread { gameId: string; threadId: string; state: ThreadState; clock: number; canInterrupt: boolean; metadata: Record<string, unknown>; updatedDay: number }
export interface Commitment { gameId: string; commitmentId: string; characterId: string; deadlineDay: number; sceneId: string | null; status: CommitmentStatus; onMissEffects: unknown[] }
export interface InboxEvent { eventId: string; gameId: string; characterId: string; eventType: string; payload: Record<string, unknown>; unread: boolean; createdDay: number }
export type NewInboxEvent = Pick<InboxEvent, 'gameId' | 'characterId' | 'eventType' | 'payload' | 'createdDay'>;

export interface WorldClockRepository { get(gameId: string): Promise<WorldClock>; set(gameId: string, clock: WorldClock): Promise<void> }
export interface RelationshipStore { listForGame(gameId: string): Promise<Relationship[]>; put(r: Relationship): Promise<void> }
export interface StoryThreadStore { listForGame(gameId: string): Promise<StoryThread[]>; put(t: StoryThread): Promise<void> }
export interface CommitmentStore {
  /** All PENDING commitments; the effects code decides what is overdue (deadline < today). */
  listPending(gameId: string): Promise<Commitment[]>;
  /** Only PENDING resolves; false when already resolved. */
  resolve(gameId: string, commitmentId: string, status: Exclude<CommitmentStatus, 'PENDING'>): Promise<boolean>;
}
export interface InboxStore { add(e: NewInboxEvent): Promise<void>; listUnread(gameId: string): Promise<InboxEvent[]> }

export interface WorldPorts {
  clock: WorldClockRepository;
  relationships: RelationshipStore;
  threads: StoryThreadStore;
  commitments: CommitmentStore;
  inbox: InboxStore;
}
