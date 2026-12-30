// api/runtime/src/state/ports.ts
// SC-501: ports for durable player state, keyed by player AND game. DB-free: persistence is
// injected (Postgres adapters live in server/src/runtime/).
//
// Flags are permanent. There is deliberately NO clear/unset/delete method on any port here:
// the only way to "revert" is a new game.

import type { RunEnding } from './run-endings.js';

/** Thrown when a write names a game that does not exist for that player. */
export class GameNotFoundError extends Error {
  constructor(
    readonly playerId: string,
    readonly gameId: string,
  ) {
    super(`no game ${gameId} for player ${playerId}`);
    this.name = 'GameNotFoundError';
  }
}

export type RunStatus = 'active' | 'completed' | 'abandoned';

/** A run: one finite playthrough. The player's "global save" is the set of their completed runs, never a stored copy. */
export interface Game {
  gameId: string;
  playerId: string;
  createdAt: Date;
  status: RunStatus;
  protagonist: string;
  /** The ending reached. Set while the run is still active: gameplay is over, only the canon choice is left. */
  ending: RunEnding | null;
  endedAt: Date | null;
  canon: boolean;
}

/** Thrown when a player who still has an active run starts another. */
export class ActiveRunExistsError extends Error {
  constructor(readonly playerId: string) {
    super(`player ${playerId} already has an active run`);
    this.name = 'ActiveRunExistsError';
  }
}

export type RunConflictCode =
  /** A gameplay write (or a different outcome) on a completed or abandoned run. */
  | 'run_ended'
  /** A gameplay write after the ending: complete or abandon the run. */
  | 'run_ending_reached'
  /** Completing a run that has not reached an ending. */
  | 'ending_not_reached'
  | 'canon_requires_romance'
  | 'heroine_has_canon'
  | 'protagonist_has_canon';

/** Thrown when a run's state does not allow the operation. Nothing was written. */
export class RunConflictError extends Error {
  constructor(readonly code: RunConflictCode, readonly gameId: string) {
    super(`${code}: run ${gameId}`);
    this.name = 'RunConflictError';
  }
}

export interface GameRepository {
  /** "New game": the server generates the game id. Old games are kept. Throws ActiveRunExistsError. */
  startGame(playerId: string): Promise<{ gameId: string }>;
  getGame(playerId: string, gameId: string): Promise<Game | undefined>;
  getActiveRun(playerId: string): Promise<Game | undefined>;
  /** Newest first. */
  listRuns(playerId: string): Promise<Game[]>;
  /**
   * Every gameplay write calls this first, in its own transaction: it locks the run until that transaction ends, so the
   * run cannot finish underneath the write. Throws GameNotFoundError or RunConflictError.
   */
  assertPlayable(playerId: string, gameId: string): Promise<void>;
  /**
   * Only for adapters without transactions: runs `work` while no other gameplay write, completion or abandonment of the
   * same run is in progress. Not reentrant. Postgres leaves it out; there the row lock of assertPlayable does this.
   */
  runExclusive?<T>(gameId: string, work: () => Promise<T>): Promise<T>;
  /** Stores the ending an active run reached. The first one stands. */
  recordEnding(playerId: string, gameId: string, ending: RunEnding): Promise<void>;
  /**
   * The run's last day is over: stores TIME_LIMIT_ENDING and completes the run. False, and nothing written, when the run
   * already has an ending or is over. Part of a gameplay write, so call it after assertPlayable, under the same lock.
   */
  endByTimeLimit(playerId: string, gameId: string): Promise<boolean>;
  /** Ends the run and settles canon in one step. Repeating it with the same choice returns the same run. */
  completeRun(playerId: string, gameId: string, canon: boolean): Promise<Game>;
  /** Safe to repeat; a completed run cannot be abandoned. */
  abandonRun(playerId: string, gameId: string): Promise<Game>;
}

export type SetFlagResult = 'set' | 'already_set';

export interface GameFlagRepository {
  /**
   * Sets a flag for a (player, game). Setting an already-set flag is a silent no-op that reports
   * 'already_set'. Throws GameNotFoundError for an unknown game and rejects invalid and reserved (`canon_`) slugs.
   */
  setFlag(playerId: string, gameId: string, flagSlug: string): Promise<SetFlagResult>;
  /**
   * Every flag set in the game, plus a derived `canon_<heroine>_committed` for each canon run that ended before it.
   * Unknown player/game = empty set.
   */
  getTrueFlags(playerId: string, gameId: string): Promise<Set<string>>;
}

/** The current resolution of a game: which scene artifact, from which revision, plus pinned cast (SC-507). */
export interface GameResolution {
  playerId: string;
  gameId: string;
  sceneSlug: string;
  artifactId: string;
  revisionId: string;
  pinnedCast: Record<string, string>;
  resolvedAt: Date;
}

export type GameResolutionInput = Omit<GameResolution, 'resolvedAt' | 'pinnedCast'> & {
  pinnedCast?: Record<string, string>;
};

export interface ResolutionRepository {
  /** One row per game: a second write replaces the first. Throws GameNotFoundError, or RunConflictError if the run is over. */
  upsert(input: GameResolutionInput): Promise<void>;
  /**
   * Atomically returns the existing pin if it already matches `(sceneSlug, revisionId)` or
   * inserts/updates to `input` and returns the committed row (SC-507).
   */
  pinIfUnpinned?(input: GameResolutionInput): Promise<GameResolution>;
  get(playerId: string, gameId: string): Promise<GameResolution | undefined>;
}

/** Per-dialogue node cursor, plus the game-wide vars as of this row's last write, for a (player, game) under a pinned revision (SC-506). */
export interface DialogueProgress {
  playerId: string;
  gameId: string;
  dialogueSlug: string;
  currentNodeId: string;
  revisionId: string;
  state: Record<string, string>;
  stats: Record<string, number>;
  storyBeat: string | null;
  updatedAt: Date;
}

export type DialogueProgressInput = Omit<DialogueProgress, 'updatedAt'>;

/** Values shared by every dialogue in a game. */
export type GameVars = Pick<DialogueProgress, 'state' | 'stats' | 'storyBeat'>;

export interface DialogueProgressRepository {
  /** Each write stores the game's full vars, so the most recently written row holds the current ones. */
  getGameVars(playerId: string, gameId: string): Promise<GameVars>;
  get(playerId: string, gameId: string, dialogueSlug: string, opts?: { forUpdate?: boolean }): Promise<DialogueProgress | undefined>;
  upsert(input: DialogueProgressInput): Promise<void>;
}

/** Player-scoped unlocked ending in the Ending Codex (survives across replays). Mirrors db/ PgEndingCodexRepository. */
export interface DiscoveredEnding {
  playerId: string;
  characterId: string;
  endingId: string;
  firstUnlockedAt: string;
}

export interface DiscoveredEndingRepository {
  /** Insert-only: returns true when newly unlocked, false if already discovered. */
  unlock(playerId: string, characterId: string, endingId: string): Promise<boolean>;
  list(playerId: string): Promise<DiscoveredEnding[]>;
}
