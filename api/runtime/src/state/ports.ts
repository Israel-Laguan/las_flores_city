// api/runtime/src/state/ports.ts
// SC-501: ports for durable player state, keyed by player AND game. DB-free: persistence is
// injected (Postgres adapters live in server/src/runtime/).
//
// Flags are permanent. There is deliberately NO clear/unset/delete method on any port here:
// the only way to "revert" is a new game.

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

export interface Game {
  gameId: string;
  playerId: string;
  createdAt: Date;
}

export interface GameRepository {
  /** "New game": the server generates the game id. Old games are kept. */
  startGame(playerId: string): Promise<{ gameId: string }>;
  getGame(playerId: string, gameId: string): Promise<Game | undefined>;
}

export type SetFlagResult = 'set' | 'already_set';

export interface GameFlagRepository {
  /**
   * Sets a flag for a (player, game). Setting an already-set flag is a silent no-op that reports
   * 'already_set'. Throws GameNotFoundError for an unknown game and rejects invalid slugs.
   */
  setFlag(playerId: string, gameId: string, flagSlug: string): Promise<SetFlagResult>;
  /** Every flag set in the game. Unknown player/game = empty set. */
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
  /** One row per game: a second write replaces the first. Throws GameNotFoundError for an unknown game. */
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
