// Runtime adapters for the Selective Simulation tables (runtime.relationships / story_threads / commitments /
// inbox_events / discovered_endings). Thin, plain-typed; same style as PgGameStateRepositories: default to the
// existing oltpPool via queryOLTP, injectable query function so the same code runs as the `runtime` role.
import { queryOLTP } from '@las-flores/infra';
import type { QueryFn } from '../queryFn.js';

export const RELATIONSHIP_AXES = ['trust', 'familiarity', 'alignment', 'tension', 'debt', 'visibility'] as const;
export type RelationshipAxis = (typeof RELATIONSHIP_AXES)[number];
export const THREAD_STATES = ['DORMANT', 'ACTIVE', 'ESCALATING', 'CRITICAL', 'RESOLVED', 'FAILED'] as const;
export type ThreadState = (typeof THREAD_STATES)[number];
export type CommitmentStatus = 'PENDING' | 'MET' | 'MISSED' | 'CANCELLED';

export type Relationship = Record<RelationshipAxis, number> & {
  gameId: string; characterId: string; status: string; posture: string | null; dailyVibe: string | null;
  memory: unknown[]; flags: Record<string, unknown>; lastEncounterDay: number | null; lastDecayDay: number | null;
};
export interface StoryThread { gameId: string; threadId: string; state: ThreadState; clock: number; canInterrupt: boolean; metadata: Record<string, unknown>; updatedDay: number }
export interface Commitment { gameId: string; commitmentId: string; characterId: string; deadlineDay: number; sceneId: string | null; status: CommitmentStatus; onMissEffects: unknown[] }
export interface InboxEvent { eventId: string; gameId: string; characterId: string; eventType: string; payload: Record<string, unknown>; unread: boolean; createdDay: number }
export interface DiscoveredEnding { playerId: string; characterId: string; endingId: string; firstUnlockedAt: string }

const asRel = (r: any): Relationship => ({
  gameId: r.game_id, characterId: r.character_id, trust: r.trust, familiarity: r.familiarity, alignment: r.alignment, tension: r.tension,
  debt: r.debt, visibility: r.visibility, status: r.status, posture: r.posture, dailyVibe: r.daily_vibe, memory: r.memory, flags: r.flags,
  lastEncounterDay: r.last_encounter_day, lastDecayDay: r.last_decay_day,
});

const asCommitment = (r: any): Commitment => ({ gameId: r.game_id, commitmentId: r.commitment_id, characterId: r.character_id, deadlineDay: r.deadline_day, sceneId: r.scene_id, status: r.status, onMissEffects: r.on_miss_effects });

export class PgRelationshipRepository {
  constructor(private readonly query: QueryFn = queryOLTP) {}

  async get(gameId: string, characterId: string): Promise<Relationship | null> {
    const { rows } = await this.query('SELECT * FROM runtime.relationships WHERE game_id = $1 AND character_id = $2', [gameId, characterId]);
    return rows[0] ? asRel(rows[0]) : null;
  }

  /** Upsert the full row (axes are SMALLINT; callers clamp to their own range). */
  async put(r: Relationship): Promise<void> {
    await this.query(
      `INSERT INTO runtime.relationships (game_id, character_id, trust, familiarity, alignment, tension, debt, visibility, status, posture, daily_vibe, memory, flags, last_encounter_day, last_decay_day)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (game_id, character_id) DO UPDATE SET trust = EXCLUDED.trust, familiarity = EXCLUDED.familiarity, alignment = EXCLUDED.alignment,
         tension = EXCLUDED.tension, debt = EXCLUDED.debt, visibility = EXCLUDED.visibility, status = EXCLUDED.status, posture = EXCLUDED.posture,
         daily_vibe = EXCLUDED.daily_vibe, memory = EXCLUDED.memory, flags = EXCLUDED.flags, last_encounter_day = EXCLUDED.last_encounter_day,
         last_decay_day = EXCLUDED.last_decay_day`,
      [r.gameId, r.characterId, r.trust, r.familiarity, r.alignment, r.tension, r.debt, r.visibility, r.status, r.posture, r.dailyVibe,
        JSON.stringify(r.memory), JSON.stringify(r.flags), r.lastEncounterDay, r.lastDecayDay],
    );
  }

  async listForGame(gameId: string): Promise<Relationship[]> {
    return (await this.query('SELECT * FROM runtime.relationships WHERE game_id = $1 ORDER BY character_id', [gameId])).rows.map(asRel);
  }
}

export class PgStoryThreadRepository {
  constructor(private readonly query: QueryFn = queryOLTP) {}

  async put(t: StoryThread): Promise<void> {
    await this.query(
      `INSERT INTO runtime.story_threads (game_id, thread_id, state, clock, can_interrupt, metadata, updated_day) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (game_id, thread_id) DO UPDATE SET state = EXCLUDED.state, clock = EXCLUDED.clock, can_interrupt = EXCLUDED.can_interrupt,
         metadata = EXCLUDED.metadata, updated_day = EXCLUDED.updated_day`,
      [t.gameId, t.threadId, t.state, t.clock, t.canInterrupt, JSON.stringify(t.metadata), t.updatedDay],
    );
  }

  async listForGame(gameId: string): Promise<StoryThread[]> {
    const { rows } = await this.query('SELECT * FROM runtime.story_threads WHERE game_id = $1 ORDER BY thread_id', [gameId]);
    return rows.map((r) => ({ gameId: r.game_id, threadId: r.thread_id, state: r.state, clock: r.clock, canInterrupt: r.can_interrupt, metadata: r.metadata, updatedDay: r.updated_day }));
  }
}

export class PgCommitmentRepository {
  constructor(private readonly query: QueryFn = queryOLTP) {}

  async add(c: Omit<Commitment, 'status'>): Promise<void> {
    await this.query(
      `INSERT INTO runtime.commitments (game_id, commitment_id, character_id, deadline_day, scene_id, on_miss_effects) VALUES ($1,$2,$3,$4,$5,$6)`,
      [c.gameId, c.commitmentId, c.characterId, c.deadlineDay, c.sceneId, JSON.stringify(c.onMissEffects)],
    );
  }

  /** Only a PENDING commitment can resolve; returns false when it was already resolved (or unknown). */
  async resolve(gameId: string, commitmentId: string, status: Exclude<CommitmentStatus, 'PENDING'>): Promise<boolean> {
    const { rowCount } = await this.query(
      `UPDATE runtime.commitments SET status = $3 WHERE game_id = $1 AND commitment_id = $2 AND status = 'PENDING'`, [gameId, commitmentId, status]);
    return (rowCount ?? 0) > 0;
  }

  async listPending(gameId: string): Promise<Commitment[]> {
    const { rows } = await this.query(`SELECT * FROM runtime.commitments WHERE game_id = $1 AND status = 'PENDING' ORDER BY deadline_day, commitment_id`, [gameId]);
    return rows.map(asCommitment);
  }

  async listDue(gameId: string, today: number): Promise<Commitment[]> {
    const { rows } = await this.query(`SELECT * FROM runtime.commitments WHERE game_id = $1 AND status = 'PENDING' AND deadline_day <= $2 ORDER BY deadline_day, commitment_id`, [gameId, today]);
    return rows.map(asCommitment);
  }
}

export class PgInboxRepository {
  constructor(private readonly query: QueryFn = queryOLTP) {}

  async add(e: Pick<InboxEvent, 'gameId' | 'characterId' | 'eventType' | 'payload' | 'createdDay'>): Promise<void> {
    await this.query('INSERT INTO runtime.inbox_events (game_id, character_id, event_type, payload, created_day) VALUES ($1,$2,$3,$4,$5)',
      [e.gameId, e.characterId, e.eventType, JSON.stringify(e.payload), e.createdDay]);
  }

  async listUnread(gameId: string): Promise<InboxEvent[]> {
    const { rows } = await this.query('SELECT * FROM runtime.inbox_events WHERE game_id = $1 AND unread ORDER BY event_id', [gameId]);
    return rows.map((r) => ({ eventId: String(r.event_id), gameId: r.game_id, characterId: r.character_id, eventType: r.event_type, payload: r.payload, unread: r.unread, createdDay: r.created_day }));
  }

  async markRead(gameId: string, eventId: string): Promise<boolean> {
    return ((await this.query('UPDATE runtime.inbox_events SET unread = FALSE WHERE game_id = $1 AND event_id = $2 AND unread', [gameId, eventId])).rowCount ?? 0) > 0;
  }
}

export class PgEndingCodexRepository {
  constructor(private readonly query: QueryFn = queryOLTP) {}

  /** Idempotent; returns true only the first time this player unlocks the ending (across all replays). */
  async unlock(playerId: string, characterId: string, endingId: string): Promise<boolean> {
    const { rowCount } = await this.query(
      'INSERT INTO runtime.discovered_endings (player_id, character_id, ending_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [playerId, characterId, endingId]);
    return (rowCount ?? 0) > 0;
  }

  async list(playerId: string): Promise<DiscoveredEnding[]> {
    const { rows } = await this.query('SELECT * FROM runtime.discovered_endings WHERE player_id = $1 ORDER BY first_unlocked_at, character_id, ending_id', [playerId]);
    return rows.map((r) => ({ playerId: r.player_id, characterId: r.character_id, endingId: r.ending_id, firstUnlockedAt: new Date(r.first_unlocked_at).toISOString() }));
  }
}
