// SC-M3 T3 (SC-501): Postgres adapters for runtime player state (migration 108), keyed by
// player AND game. Same style as PgArtifactReader: they default to the existing oltpPool via
// queryOLTP (no new pool, AGENTS hard constraint) and take an injectable query function so the one
// shared contract suite can also run them over a connection logged in as the `runtime` role.
//
// Flags are write-once: setFlag is a single INSERT ... ON CONFLICT DO NOTHING. There is no UPDATE
// or DELETE of flags here, and the `runtime` role is not granted either, so the guarantee is a grant.

import { queryOLTP } from '@las-flores/infra';
import { canonCommittedFlag, isReservedFlagSlug, isUuid, validateWritableFlagSlug } from '@las-flores/api-contracts';
import {
  ActiveRunExistsError,
  GameNotFoundError,
  RunConflictError,
  TIME_LIMIT_ENDING,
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
  type RunConflictCode,
  type RunEnding,
  type RunStatus,
  type SetFlagResult,
} from '@las-flores/api-runtime';
import type { QueryFn } from '../queryFn.js';

const FOREIGN_KEY_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';
const RUN_COLUMNS = 'game_id, player_id, created_at, status, protagonist, heroine, ending_id, ending_kind, ended_at, canon';

interface RunRow {
  game_id: string; player_id: string; created_at: Date; status: RunStatus; protagonist: string; heroine: string | null;
  ending_id: string | null; ending_kind: RunEnding['kind'] | null; ended_at: Date | null; canon: boolean;
}

const toRun = (r: RunRow): Game => ({
  gameId: r.game_id,
  playerId: r.player_id,
  createdAt: r.created_at,
  status: r.status,
  protagonist: r.protagonist,
  ending: r.ending_id && r.ending_kind ? { heroine: r.heroine, endingId: r.ending_id, kind: r.ending_kind } : null,
  endedAt: r.ended_at,
  canon: r.canon,
});

/** Name of the unique index a write violated (migrations 115 / db 014), if that is what failed. */
const violatedIndex = (err: unknown): string | undefined => {
  const e = err as { code?: string; constraint?: string } | null;
  return e?.code === UNIQUE_VIOLATION ? e.constraint : undefined;
};
const CANON_CONFLICTS: Readonly<Record<string, RunConflictCode>> = {
  games_canon_heroine_idx: 'heroine_has_canon',
  games_canon_protagonist_idx: 'protagonist_has_canon',
};
/** Why a run takes no gameplay writes. */
const blockedCode = (status: RunStatus): RunConflictCode => (status === 'active' ? 'run_ending_reached' : 'run_ended');

const isFkViolation = (err: unknown): boolean => (err as { code?: string } | null)?.code === FOREIGN_KEY_VIOLATION;

// player_id / game_id are UUID columns (migration 108): a malformed id would make Postgres raise
// 22P02 before any row lookup, rejecting with a raw database error. Reads must answer "not found"
// and writes must throw GameNotFoundError, matching the in-memory adapters' port contract.
const hasValidKey = (playerId: string, gameId: string): boolean => isUuid(playerId) && isUuid(gameId);

export class PgGameRepository implements GameRepository {
  constructor(private readonly query: QueryFn = queryOLTP) {}

  async startGame(playerId: string): Promise<{ gameId: string }> {
    try {
      const { rows } = await this.query('INSERT INTO runtime.games (player_id) VALUES ($1) RETURNING game_id', [playerId]);
      return { gameId: rows[0].game_id as string };
    } catch (err) {
      if (violatedIndex(err) === 'games_one_active_run_idx') throw new ActiveRunExistsError(playerId);
      throw err;
    }
  }

  async getGame(playerId: string, gameId: string): Promise<Game | undefined> {
    if (!hasValidKey(playerId, gameId)) return undefined;
    const { rows } = await this.query(`SELECT ${RUN_COLUMNS} FROM runtime.games WHERE player_id = $1 AND game_id = $2`, [playerId, gameId]);
    return rows[0] ? toRun(rows[0]) : undefined;
  }

  async getActiveRun(playerId: string): Promise<Game | undefined> {
    if (!isUuid(playerId)) return undefined;
    const { rows } = await this.query(`SELECT ${RUN_COLUMNS} FROM runtime.games WHERE player_id = $1 AND status = 'active'`, [playerId]);
    return rows[0] ? toRun(rows[0]) : undefined;
  }

  async listRuns(playerId: string): Promise<Game[]> {
    if (!isUuid(playerId)) return [];
    const { rows } = await this.query(`SELECT ${RUN_COLUMNS} FROM runtime.games WHERE player_id = $1 ORDER BY created_at DESC, game_id`, [playerId]);
    return rows.map(toRun);
  }

  /** The row lock lasts until the caller's transaction ends, so this needs a transaction-bound query function. */
  async assertPlayable(playerId: string, gameId: string): Promise<void> {
    if (!hasValidKey(playerId, gameId)) throw new GameNotFoundError(playerId, gameId);
    const { rows } = await this.query(
      'SELECT status, ending_id FROM runtime.games WHERE player_id = $1 AND game_id = $2 FOR UPDATE', [playerId, gameId]);
    if (!rows[0]) throw new GameNotFoundError(playerId, gameId);
    if (rows[0].status !== 'active' || rows[0].ending_id !== null) throw new RunConflictError(blockedCode(rows[0].status), gameId);
  }

  async recordEnding(playerId: string, gameId: string, ending: RunEnding): Promise<void> {
    if (!hasValidKey(playerId, gameId)) throw new GameNotFoundError(playerId, gameId);
    await this.query(
      `UPDATE runtime.games SET heroine = $3, ending_id = $4, ending_kind = $5
        WHERE player_id = $1 AND game_id = $2 AND status = 'active' AND ending_id IS NULL`,
      [playerId, gameId, ending.heroine, ending.endingId, ending.kind],
    );
  }

  async endByTimeLimit(playerId: string, gameId: string): Promise<boolean> {
    if (!hasValidKey(playerId, gameId)) throw new GameNotFoundError(playerId, gameId);
    const { rows } = await this.query(
      `UPDATE runtime.games SET ending_id = $3, ending_kind = $4, status = 'completed', ended_at = clock_timestamp()
        WHERE player_id = $1 AND game_id = $2 AND status = 'active' AND ending_id IS NULL RETURNING game_id`,
      [playerId, gameId, TIME_LIMIT_ENDING.endingId, TIME_LIMIT_ENDING.kind],
    );
    return rows.length === 1;
  }

  /** One UPDATE decides the ending and canon together; when it matches nothing, the run's state says why. */
  async completeRun(playerId: string, gameId: string, canon: boolean): Promise<Game> {
    if (!hasValidKey(playerId, gameId)) throw new GameNotFoundError(playerId, gameId);
    try {
      const { rows } = await this.query(
        `UPDATE runtime.games SET status = 'completed', canon = $3, ended_at = clock_timestamp()
          WHERE player_id = $1 AND game_id = $2 AND status = 'active' AND ending_id IS NOT NULL
            AND (NOT $3::boolean OR ending_kind = 'romance')
          RETURNING ${RUN_COLUMNS}`,
        [playerId, gameId, canon],
      );
      if (rows[0]) return toRun(rows[0]);
    } catch (err) {
      const code = CANON_CONFLICTS[violatedIndex(err) ?? ''];
      if (code) throw new RunConflictError(code, gameId);
      throw err;
    }
    const run = await this.getGame(playerId, gameId);
    if (!run) throw new GameNotFoundError(playerId, gameId);
    if (run.status === 'completed' && run.canon === canon) return run; // a retry whose first answer was lost
    if (run.status !== 'active') throw new RunConflictError('run_ended', gameId);
    throw new RunConflictError(run.ending ? 'canon_requires_romance' : 'ending_not_reached', gameId);
  }

  async abandonRun(playerId: string, gameId: string): Promise<Game> {
    if (!hasValidKey(playerId, gameId)) throw new GameNotFoundError(playerId, gameId);
    const { rows } = await this.query(
      `UPDATE runtime.games SET status = 'abandoned', ended_at = clock_timestamp()
        WHERE player_id = $1 AND game_id = $2 AND status = 'active' RETURNING ${RUN_COLUMNS}`,
      [playerId, gameId],
    );
    const run = rows[0] ? toRun(rows[0]) : await this.getGame(playerId, gameId);
    if (!run) throw new GameNotFoundError(playerId, gameId);
    if (run.status !== 'abandoned') throw new RunConflictError('run_ended', gameId);
    return run;
  }
}

export class PgGameFlagRepository implements GameFlagRepository {
  constructor(private readonly query: QueryFn = queryOLTP) {}

  async setFlag(playerId: string, gameId: string, flagSlug: string): Promise<SetFlagResult> {
    validateWritableFlagSlug(flagSlug);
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
    // Canon runs that ended before this one did; for the active run (no ended_at) that is all of them.
    const { rows } = await this.query(
      `SELECT flag_slug, NULL AS heroine FROM runtime.game_flags WHERE player_id = $1 AND game_id = $2
       UNION ALL
       SELECT NULL, past.heroine FROM runtime.games run
         JOIN runtime.games past ON past.player_id = run.player_id AND past.canon AND past.game_id <> run.game_id
        WHERE run.player_id = $1 AND run.game_id = $2 AND (run.ended_at IS NULL OR past.ended_at < run.ended_at)`,
      [playerId, gameId],
    );
    const stored = rows.flatMap((r) => (r.flag_slug && !isReservedFlagSlug(r.flag_slug) ? [r.flag_slug as string] : []));
    return new Set([...stored, ...rows.flatMap((r) => (r.heroine ? [canonCommittedFlag(r.heroine)] : []))]);
  }
}

/** Pinning runs as a single statement without a transaction, so it locks and checks the run itself. */
const FROM_PLAYABLE_RUN = `SELECT run.player_id, run.game_id, $3, $4, $5::uuid, $6::jsonb
           FROM (SELECT player_id, game_id FROM runtime.games
                  WHERE player_id = $1 AND game_id = $2 AND status = 'active' AND ending_id IS NULL FOR UPDATE) run`;

export class PgResolutionRepository implements ResolutionRepository {
  constructor(private readonly query: QueryFn = queryOLTP) {}

  async upsert(input: GameResolutionInput): Promise<void> {
    if (!hasValidKey(input.playerId, input.gameId)) throw new GameNotFoundError(input.playerId, input.gameId);
    try {
      const { rows } = await this.query(
        `INSERT INTO runtime.game_resolution (player_id, game_id, scene_slug, artifact_id, revision_id, pinned_cast)
         ${FROM_PLAYABLE_RUN}
         ON CONFLICT (player_id, game_id) DO UPDATE
           SET scene_slug = EXCLUDED.scene_slug, artifact_id = EXCLUDED.artifact_id,
               revision_id = EXCLUDED.revision_id, pinned_cast = EXCLUDED.pinned_cast, resolved_at = NOW()
         RETURNING game_id`,
        [input.playerId, input.gameId, input.sceneSlug, input.artifactId, input.revisionId, JSON.stringify(input.pinnedCast ?? {})],
      );
      if (!rows[0]) await this.explainRefusal(input);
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
         ${FROM_PLAYABLE_RUN}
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
      const row = rows[0] ?? (await this.explainRefusal(input));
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

  /** The guarded insert wrote nothing: the game is unknown or its run is over. */
  private async explainRefusal({ playerId, gameId }: GameResolutionInput): Promise<never> {
    const { rows } = await this.query('SELECT status FROM runtime.games WHERE player_id = $1 AND game_id = $2', [playerId, gameId]);
    if (!rows[0]) throw new GameNotFoundError(playerId, gameId);
    throw new RunConflictError(blockedCode(rows[0].status), gameId);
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
