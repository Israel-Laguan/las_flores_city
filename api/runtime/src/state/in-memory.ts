// api/runtime/src/state/in-memory.ts
// SC-501: in-memory player-state repositories for unit tests and the shared contract suite. They
// mirror the Postgres adapters (same errors, same write-once flag semantics).

import { randomUUID } from 'node:crypto';
import { validateFlagSlug } from '@las-flores/api-contracts';
import type { FlagStateRepository } from '../flags.js';
import {
  GameNotFoundError,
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

  async startGame(playerId: string): Promise<{ gameId: string }> {
    const gameId = randomUUID();
    this.games.set(key(playerId, gameId), { gameId, playerId, createdAt: new Date() });
    return { gameId };
  }

  async getGame(playerId: string, gameId: string): Promise<Game | undefined> {
    const game = this.games.get(key(playerId, gameId));
    return game === undefined ? undefined : { ...game };
  }
}

export class InMemoryGameFlagRepository implements GameFlagRepository {
  private flags = new Map<string, Set<string>>();

  constructor(private readonly games: GameRepository) {}

  async setFlag(playerId: string, gameId: string, flagSlug: string): Promise<SetFlagResult> {
    validateFlagSlug(flagSlug);
    if ((await this.games.getGame(playerId, gameId)) === undefined) throw new GameNotFoundError(playerId, gameId);
    const k = key(playerId, gameId);
    const set = this.flags.get(k) ?? new Set<string>();
    if (set.has(flagSlug)) return 'already_set';
    set.add(flagSlug);
    this.flags.set(k, set);
    return 'set';
  }

  async getTrueFlags(playerId: string, gameId: string): Promise<Set<string>> {
    return new Set(this.flags.get(key(playerId, gameId)));
  }
}

export class InMemoryResolutionRepository implements ResolutionRepository {
  private rows = new Map<string, GameResolution>();

  constructor(private readonly games: GameRepository) {}

  async upsert(input: GameResolutionInput): Promise<void> {
    if ((await this.games.getGame(input.playerId, input.gameId)) === undefined) {
      throw new GameNotFoundError(input.playerId, input.gameId);
    }
    this.rows.set(key(input.playerId, input.gameId), {
      ...input,
      pinnedCast: { ...(input.pinnedCast ?? {}) },
      resolvedAt: new Date(),
    });
  }

  async pinIfUnpinned(input: GameResolutionInput): Promise<GameResolution> {
    if ((await this.games.getGame(input.playerId, input.gameId)) === undefined) {
      throw new GameNotFoundError(input.playerId, input.gameId);
    }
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
