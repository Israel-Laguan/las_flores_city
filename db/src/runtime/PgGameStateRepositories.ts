// SC-M3 T3 (SC-501): Postgres adapters for runtime player state (migration 108), keyed by
// player AND game. Same style as PgArtifactReader: they default to the existing oltpPool via
// queryOLTP (no new pool, AGENTS hard constraint) and take an injectable query function so the one
// shared contract suite can also run them over a connection logged in as the `runtime` role.
//
// Flags are write-once: setFlag is a single INSERT ... ON CONFLICT DO NOTHING. There is no UPDATE
// or DELETE here, and the `runtime` role is not granted either, so the guarantee is a grant.

import { queryOLTP } from '@las-flores/infra';
import { isUuid, validateFlagSlug } from '@las-flores/api-contracts';
import {
  GameNotFoundError,
  type DialogueProgress,
  type DialogueProgressInput,
  type DialogueProgressRepository,
  type Game,
  type GameFlagRepository,
  type GameRepository,
  type GameResolution,
  type GameResolutionInput,
  type GameVars,
  type ResolutionRepository,
  type SetFlagResult,
} from '@las-flores/api-runtime';
import type { QueryFn } from '../queryFn.js';

const FOREIGN_KEY_VIOLATION = '23503';

const isFkViolation = (err: unknown): boolean => (err as { code?: string } | null)?.code === FOREIGN_KEY_VIOLATION;

// player_id / game_id are UUID columns (migration 108): a malformed id would make Postgres raise
// 22P02 before any row lookup, rejecting with a raw database error. Reads must answer "not found"
// and writes must throw GameNotFoundError, matching the in-memory adapters' port contract.
const hasValidKey = (playerId: string, gameId: string): boolean => isUuid(playerId) && isUuid(gameId);

export class PgGameRepository implements GameRepository {
  constructor(private readonly query: QueryFn = queryOLTP) {}

  async startGame(playerId: string): Promise<{ gameId: string }> {
    const { rows } = await this.query('INSERT INTO runtime.games (player_id) VALUES ($1) RETURNING game_id', [playerId]);
    return { gameId: rows[0].game_id as string };
  }

  async getGame(playerId: string, gameId: string): Promise<Game | undefined> {
    if (!hasValidKey(playerId, gameId)) return undefined;
    const { rows } = await this.query(
      'SELECT game_id, player_id, created_at FROM runtime.games WHERE player_id = $1 AND game_id = $2',
      [playerId, gameId],
    );
    const row = rows[0];
    return row === undefined ? undefined : { gameId: row.game_id, playerId: row.player_id, createdAt: row.created_at };
  }
}

export class PgGameFlagRepository implements GameFlagRepository {
  constructor(private readonly query: QueryFn = queryOLTP) {}

  async setFlag(playerId: string, gameId: string, flagSlug: string): Promise<SetFlagResult> {
    validateFlagSlug(flagSlug);
    if (!hasValidKey(playerId, gameId)) throw new GameNotFoundError(playerId, gameId);
    try {
      const { rows } = await this.query(
        `INSERT INTO runtime.game_flags (player_id, game_id, flag_slug) VALUES ($1, $2, $3)
         ON CONFLICT (player_id, game_id, flag_slug) DO NOTHING RETURNING flag_slug`,
        [playerId, gameId, flagSlug],
      );
      return rows.length === 1 ? 'set' : 'already_set';
    } catch (err) {
      if (isFkViolation(err)) throw new GameNotFoundError(playerId, gameId);
      throw err;
    }
  }

  async getTrueFlags(playerId: string, gameId: string): Promise<Set<string>> {
    if (!hasValidKey(playerId, gameId)) return new Set<string>();
    const { rows } = await this.query('SELECT flag_slug FROM runtime.game_flags WHERE player_id = $1 AND game_id = $2', [
      playerId,
      gameId,
    ]);
    return new Set(rows.map((r) => r.flag_slug as string));
  }
}

export class PgResolutionRepository implements ResolutionRepository {
  constructor(private readonly query: QueryFn = queryOLTP) {}

  async upsert(input: GameResolutionInput): Promise<void> {
    if (!hasValidKey(input.playerId, input.gameId)) throw new GameNotFoundError(input.playerId, input.gameId);
    try {
      await this.query(
        `INSERT INTO runtime.game_resolution (player_id, game_id, scene_slug, artifact_id, revision_id, pinned_cast)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (player_id, game_id) DO UPDATE
           SET scene_slug = EXCLUDED.scene_slug, artifact_id = EXCLUDED.artifact_id,
               revision_id = EXCLUDED.revision_id, pinned_cast = EXCLUDED.pinned_cast, resolved_at = NOW()`,
        [input.playerId, input.gameId, input.sceneSlug, input.artifactId, input.revisionId, JSON.stringify(input.pinnedCast ?? {})],
      );
    } catch (err) {
      if (isFkViolation(err)) throw new GameNotFoundError(input.playerId, input.gameId);
      throw err;
    }
  }

  async pinIfUnpinned(input: GameResolutionInput): Promise<GameResolution> {
    if (!hasValidKey(input.playerId, input.gameId)) throw new GameNotFoundError(input.playerId, input.gameId);
    try {
      const { rows } = await this.query(
        `INSERT INTO runtime.game_resolution (player_id, game_id, scene_slug, artifact_id, revision_id, pinned_cast)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (player_id, game_id) DO UPDATE
           SET scene_slug = EXCLUDED.scene_slug,
               artifact_id = CASE
                 WHEN runtime.game_resolution.scene_slug = EXCLUDED.scene_slug
                  AND runtime.game_resolution.revision_id = EXCLUDED.revision_id
                 THEN runtime.game_resolution.artifact_id
                 ELSE EXCLUDED.artifact_id
               END,
               revision_id = EXCLUDED.revision_id,
               pinned_cast = CASE
                 WHEN runtime.game_resolution.scene_slug = EXCLUDED.scene_slug
                  AND runtime.game_resolution.revision_id = EXCLUDED.revision_id
                 THEN runtime.game_resolution.pinned_cast
                 ELSE EXCLUDED.pinned_cast
               END,
               resolved_at = CASE
                 WHEN runtime.game_resolution.scene_slug = EXCLUDED.scene_slug
                  AND runtime.game_resolution.revision_id = EXCLUDED.revision_id
                 THEN runtime.game_resolution.resolved_at
                 ELSE NOW()
               END
         RETURNING player_id, game_id, scene_slug, artifact_id, revision_id, pinned_cast, resolved_at`,
        [input.playerId, input.gameId, input.sceneSlug, input.artifactId, input.revisionId, JSON.stringify(input.pinnedCast ?? {})],
      );
      const row = rows[0];
      return {
        playerId: row.player_id,
        gameId: row.game_id,
        sceneSlug: row.scene_slug,
        artifactId: row.artifact_id,
        revisionId: row.revision_id,
        pinnedCast: (row.pinned_cast as Record<string, string> | null) ?? {},
        resolvedAt: row.resolved_at,
      };
    } catch (err) {
      if (isFkViolation(err)) throw new GameNotFoundError(input.playerId, input.gameId);
      throw err;
    }
  }

  async get(playerId: string, gameId: string): Promise<GameResolution | undefined> {
    if (!hasValidKey(playerId, gameId)) return undefined;
    const { rows } = await this.query(
      `SELECT player_id, game_id, scene_slug, artifact_id, revision_id, pinned_cast, resolved_at
         FROM runtime.game_resolution WHERE player_id = $1 AND game_id = $2`,
      [playerId, gameId],
    );
    const row = rows[0];
    return row === undefined
      ? undefined
      : {
          playerId: row.player_id,
          gameId: row.game_id,
          sceneSlug: row.scene_slug,
          artifactId: row.artifact_id,
          revisionId: row.revision_id,
          pinnedCast: (row.pinned_cast as Record<string, string> | null) ?? {},
          resolvedAt: row.resolved_at,
        };
  }
}

export class PgDialogueProgressRepository implements DialogueProgressRepository {
  constructor(private readonly query: QueryFn = queryOLTP) {}

  async get(
    playerId: string,
    gameId: string,
    dialogueSlug: string,
    opts?: { forUpdate?: boolean },
  ): Promise<DialogueProgress | undefined> {
    if (!hasValidKey(playerId, gameId)) return undefined;
    if (opts?.forUpdate) {
      // Lock the parent game row first so concurrent first-choice requests serialize even before a progress row exists.
      await this.query('SELECT 1 FROM runtime.games WHERE player_id = $1 AND game_id = $2 FOR UPDATE', [playerId, gameId]);
    }
    const lock = opts?.forUpdate ? ' FOR UPDATE' : '';
    const { rows } = await this.query(
      `SELECT player_id, game_id, dialogue_slug, current_node_id, revision_id, state, stats, story_beat, updated_at
         FROM runtime.game_dialogue_progress WHERE player_id = $1 AND game_id = $2 AND dialogue_slug = $3${lock}`,
      [playerId, gameId, dialogueSlug],
    );
    const row = rows[0];
    return row === undefined
      ? undefined
      : {
          playerId: row.player_id,
          gameId: row.game_id,
          dialogueSlug: row.dialogue_slug,
          currentNodeId: row.current_node_id,
          revisionId: row.revision_id,
          state: (row.state as Record<string, string> | null) ?? {},
          stats: (row.stats as Record<string, number> | null) ?? {},
          storyBeat: (row.story_beat as string | null) ?? null,
          updatedAt: row.updated_at,
        };
  }

  async getGameVars(playerId: string, gameId: string): Promise<GameVars> {
    if (!hasValidKey(playerId, gameId)) return { state: {}, stats: {}, storyBeat: null };
    const { rows } = await this.query(
      `SELECT state, stats, story_beat FROM runtime.game_dialogue_progress
        WHERE player_id = $1 AND game_id = $2 ORDER BY updated_at DESC LIMIT 1`,
      [playerId, gameId],
    );
    return { state: rows[0]?.state ?? {}, stats: rows[0]?.stats ?? {}, storyBeat: rows[0]?.story_beat ?? null };
  }

  async upsert(input: DialogueProgressInput): Promise<void> {
    if (!hasValidKey(input.playerId, input.gameId)) throw new GameNotFoundError(input.playerId, input.gameId);
    // clock_timestamp(), not NOW(): getGameVars orders by it, and a transaction that waited on the game lock
    // started before the one it waited for.
    try {
      await this.query(
        `INSERT INTO runtime.game_dialogue_progress (player_id, game_id, dialogue_slug, current_node_id, revision_id, state, stats, story_beat, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp())
         ON CONFLICT (player_id, game_id, dialogue_slug) DO UPDATE
           SET current_node_id = EXCLUDED.current_node_id,
               revision_id = EXCLUDED.revision_id,
               state = EXCLUDED.state,
               stats = EXCLUDED.stats,
               story_beat = EXCLUDED.story_beat,
               updated_at = EXCLUDED.updated_at`,
        [
          input.playerId,
          input.gameId,
          input.dialogueSlug,
          input.currentNodeId,
          input.revisionId,
          JSON.stringify(input.state ?? {}),
          JSON.stringify(input.stats ?? {}),
          input.storyBeat ?? null,
        ],
      );
    } catch (err) {
      if (isFkViolation(err)) throw new GameNotFoundError(input.playerId, input.gameId);
      throw err;
    }
  }
}
