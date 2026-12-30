// api/runtime/src/state/in-memory.ts
// SC-501: in-memory player-state repositories for unit tests and the shared contract suite. They
// mirror the Postgres adapters (same errors, same write-once flag semantics).

import { randomUUID } from 'node:crypto';
import { canonCommittedFlag, validateWritableFlagSlug } from '@las-flores/api-contracts';
import type { FlagStateRepository } from '../flags.js';
import { TIME_LIMIT_ENDING, type RunEnding } from './run-endings.js';
import {
  ActiveRunExistsError,
  GameNotFoundError,
  RunConflictError,
  type DialogueProgress,
  type DialogueProgressInput,
  type DialogueProgressRepository,
  type DiscoveredEnding,
  type DiscoveredEndingRepository,
  type Game,
  type GameFlagRepository,
  type GameRepository,
  type GameResolution,
  type GameResolutionInput,
  type GameVars,
  type ResolutionRepository,
  type SetFlagResult,
} from './ports.js';

const key = (playerId: string, gameId: string): string => `${playerId}\u0000${gameId}`;

export class InMemoryGameRepository implements GameRepository {
  private games = new Map<string, Game>();

  /** Order in which runs ended: dates can tie within a millisecond. */
  private readonly endedOrder: string[] = [];

  async startGame(playerId: string): Promise<{ gameId: string }> {
    if (this.runsOf(playerId).some((g) => g.status === 'active')) throw new ActiveRunExistsError(playerId);
    const gameId = randomUUID();
    this.games.set(key(playerId, gameId), {
      gameId, playerId, createdAt: new Date(), status: 'active', protagonist: 'default', ending: null, endedAt: null, canon: false,
    });
    return { gameId };
  }

  async getActiveRun(playerId: string): Promise<Game | undefined> {
    return (await this.listRuns(playerId)).find((g) => g.status === 'active');
  }

  async listRuns(playerId: string): Promise<Game[]> {
    return this.runsOf(playerId).map((g) => structuredClone(g)).reverse();
  }

  async assertPlayable(playerId: string, gameId: string): Promise<void> {
    this.assertPlayableNow(playerId, gameId);
  }

  /** Synchronous, for writes that must not let the run end between the check and the write. */
  assertPlayableNow(playerId: string, gameId: string): void {
    const run = this.require(playerId, gameId);
    if (run.status !== 'active') throw new RunConflictError('run_ended', gameId);
    if (run.ending) throw new RunConflictError('run_ending_reached', gameId);
  }

  private readonly locks = new Map<string, Promise<void>>();

  async runExclusive<T>(gameId: string, work: () => Promise<T>): Promise<T> {
    // A loop, because several waiters wake together and only the first one gets the lock.
    while (this.locks.has(gameId)) await this.locks.get(gameId);
    let release = (): void => undefined;
    this.locks.set(gameId, new Promise((resolve) => { release = resolve; }));
    try {
      return await work();
    } finally {
      this.locks.delete(gameId);
      release();
    }
  }

  async recordEnding(playerId: string, gameId: string, ending: RunEnding): Promise<void> {
    const run = this.require(playerId, gameId);
    if (run.status === 'active') run.ending ??= { ...ending };
  }

  async endByTimeLimit(playerId: string, gameId: string): Promise<boolean> {
    const run = this.require(playerId, gameId);
    if (run.status !== 'active' || run.ending) return false;
    run.ending = { ...TIME_LIMIT_ENDING };
    this.end(run, 'completed', false);
    return true;
  }

  async completeRun(playerId: string, gameId: string, canon: boolean): Promise<Game> {
    return this.runExclusive(gameId, async () => this.completeNow(playerId, gameId, canon));
  }

  async abandonRun(playerId: string, gameId: string): Promise<Game> {
    return this.runExclusive(gameId, async () => this.abandonNow(playerId, gameId));
  }

  private completeNow(playerId: string, gameId: string, canon: boolean): Game {
    const run = this.require(playerId, gameId);
    if (run.status === 'completed' && run.canon === canon) return structuredClone(run);
    if (run.status !== 'active') throw new RunConflictError('run_ended', gameId);
    if (!run.ending) throw new RunConflictError('ending_not_reached', gameId);
    if (canon) {
      if (run.ending.kind !== 'romance') throw new RunConflictError('canon_requires_romance', gameId);
      const locked = this.runsOf(playerId).filter((g) => g.canon);
      if (locked.some((g) => g.ending?.heroine === run.ending?.heroine)) throw new RunConflictError('heroine_has_canon', gameId);
      if (locked.some((g) => g.protagonist === run.protagonist)) throw new RunConflictError('protagonist_has_canon', gameId);
    }
    return this.end(run, 'completed', canon);
  }

  private abandonNow(playerId: string, gameId: string): Game {
    const run = this.require(playerId, gameId);
    if (run.status === 'completed') throw new RunConflictError('run_ended', gameId);
    return run.status === 'abandoned' ? structuredClone(run) : this.end(run, 'abandoned', false);
  }

  /** Canon runs that ended before `gameId` did; for an active run, all of them. */
  canonHeroinesBefore(playerId: string, gameId: string): string[] {
    const own = this.endedOrder.indexOf(gameId);
    return (own < 0 ? this.endedOrder : this.endedOrder.slice(0, own)).flatMap((id) => {
      const g = this.games.get(key(playerId, id));
      return g?.canon && g.ending?.heroine ? [g.ending.heroine] : [];
    });
  }

  /** Synchronous, so a check and the write after it cannot interleave with another call. */
  private runsOf(playerId: string): Game[] {
    return [...this.games.values()].filter((g) => g.playerId === playerId);
  }

  private require(playerId: string, gameId: string): Game {
    const run = this.games.get(key(playerId, gameId));
    if (!run) throw new GameNotFoundError(playerId, gameId);
    return run;
  }

  private end(run: Game, status: 'completed' | 'abandoned', canon: boolean): Game {
    Object.assign(run, { status, canon, endedAt: new Date() });
    this.endedOrder.push(run.gameId);
    return structuredClone(run);
  }

  async getGame(playerId: string, gameId: string): Promise<Game | undefined> {
    const game = this.games.get(key(playerId, gameId));
    return game === undefined ? undefined : structuredClone(game);
  }
}

export class InMemoryGameFlagRepository implements GameFlagRepository {
  private flags = new Map<string, Set<string>>();

  constructor(private readonly games: InMemoryGameRepository) {}

  async setFlag(playerId: string, gameId: string, flagSlug: string): Promise<SetFlagResult> {
    validateWritableFlagSlug(flagSlug);
    if ((await this.games.getGame(playerId, gameId)) === undefined) throw new GameNotFoundError(playerId, gameId);
    const k = key(playerId, gameId);
    const set = this.flags.get(k) ?? new Set<string>();
    if (set.has(flagSlug)) return 'already_set';
    set.add(flagSlug);
    this.flags.set(k, set);
    return 'set';
  }

  async getTrueFlags(playerId: string, gameId: string): Promise<Set<string>> {
    if ((await this.games.getGame(playerId, gameId)) === undefined) return new Set();
    return new Set([
      ...(this.flags.get(key(playerId, gameId)) ?? []),
      ...this.games.canonHeroinesBefore(playerId, gameId).map(canonCommittedFlag),
    ]);
  }
}

export class InMemoryResolutionRepository implements ResolutionRepository {
  private rows = new Map<string, GameResolution>();

  constructor(private readonly games: InMemoryGameRepository) {}

  async upsert(input: GameResolutionInput): Promise<void> {
    this.games.assertPlayableNow(input.playerId, input.gameId);
    this.rows.set(key(input.playerId, input.gameId), {
      ...input,
      pinnedCast: { ...(input.pinnedCast ?? {}) },
      resolvedAt: new Date(),
    });
  }

  async pinIfUnpinned(input: GameResolutionInput): Promise<GameResolution> {
    this.games.assertPlayableNow(input.playerId, input.gameId);
    const existing = this.rows.get(key(input.playerId, input.gameId));
    if (existing && existing.sceneSlug === input.sceneSlug && existing.revisionId === input.revisionId) {
      return { ...existing, pinnedCast: { ...existing.pinnedCast } };
    }
    const row: GameResolution = {
      ...input,
      pinnedCast: { ...(input.pinnedCast ?? {}) },
      resolvedAt: new Date(),
    };
    this.rows.set(key(input.playerId, input.gameId), row);
    return { ...row, pinnedCast: { ...row.pinnedCast } };
  }

  async get(playerId: string, gameId: string): Promise<GameResolution | undefined> {
    const row = this.rows.get(key(playerId, gameId));
    return row === undefined ? undefined : { ...row, pinnedCast: { ...row.pinnedCast } };
  }
}

export class InMemoryDialogueProgressRepository implements DialogueProgressRepository {
  private rows = new Map<string, DialogueProgress>();

  constructor(private readonly games: GameRepository) {}

  private dKey(playerId: string, gameId: string, dialogueSlug: string): string {
    return `${playerId}\u0000${gameId}\u0000${dialogueSlug}`;
  }

  async get(playerId: string, gameId: string, dialogueSlug: string): Promise<DialogueProgress | undefined> {
    const row = this.rows.get(this.dKey(playerId, gameId, dialogueSlug));
    return row === undefined
      ? undefined
      : { ...row, state: { ...row.state }, stats: { ...row.stats } };
  }

  async getGameVars(playerId: string, gameId: string): Promise<GameVars> {
    // Map keeps insertion order and upsert re-inserts, so the last match is the latest write.
    const row = [...this.rows.values()].filter((r) => r.playerId === playerId && r.gameId === gameId).at(-1);
    return { state: { ...row?.state }, stats: { ...row?.stats }, storyBeat: row?.storyBeat ?? null };
  }

  async upsert(input: DialogueProgressInput): Promise<void> {
    if ((await this.games.getGame(input.playerId, input.gameId)) === undefined) {
      throw new GameNotFoundError(input.playerId, input.gameId);
    }
    this.rows.delete(this.dKey(input.playerId, input.gameId, input.dialogueSlug));
    this.rows.set(this.dKey(input.playerId, input.gameId, input.dialogueSlug), {
      playerId: input.playerId,
      gameId: input.gameId,
      dialogueSlug: input.dialogueSlug,
      currentNodeId: input.currentNodeId,
      revisionId: input.revisionId,
      state: { ...input.state },
      stats: { ...input.stats },
      storyBeat: input.storyBeat,
      updatedAt: new Date(),
    });
  }
}

/**
 * Feeds `resolvePlayerScene` from a game-scoped repository: binds the game id so the existing
 * `getTrueFlags(playerId)` shape keeps working. A thin adapter, chosen over changing
 * FlagStateRepository (whose snapshot model serves the planning-written runtime.flag_state).
 */
export function flagsForGame(flags: GameFlagRepository, gameId: string): Pick<FlagStateRepository, 'getTrueFlags'> {
  return { getTrueFlags: (playerId) => flags.getTrueFlags(playerId, gameId) };
}

export class InMemoryDiscoveredEndingRepository implements DiscoveredEndingRepository {
  private readonly rows = new Map<string, DiscoveredEnding>();

  private key(playerId: string, characterId: string, endingId: string): string {
    return `${playerId}\u0000${characterId}\u0000${endingId}`;
  }

  async unlock(playerId: string, characterId: string, endingId: string): Promise<boolean> {
    if (!playerId || !characterId || !endingId) {
      throw new Error('InMemoryDiscoveredEndingRepository: playerId, characterId, and endingId must be non-empty');
    }
    const k = this.key(playerId, characterId, endingId);
    if (this.rows.has(k)) return false;
    this.rows.set(k, { playerId, characterId, endingId, firstUnlockedAt: new Date().toISOString() });
    return true;
  }

  async list(playerId: string): Promise<DiscoveredEnding[]> {
    return [...this.rows.values()]
      .filter((r) => r.playerId === playerId)
      .sort(
        (a, b) =>
          a.firstUnlockedAt.localeCompare(b.firstUnlockedAt) ||
          a.characterId.localeCompare(b.characterId) ||
          a.endingId.localeCompare(b.endingId),
      )
      .map((r) => ({ ...r }));
  }
}
