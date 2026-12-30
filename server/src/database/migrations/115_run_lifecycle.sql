-- 115_run_lifecycle.sql
-- Finite runs: a game is active, then completed or abandoned; one active run per player; a completed romance can be
-- locked to canon (one run per heroine and one per protagonist, for each player).
-- Mirrors db/migrations/oltp/014_run_lifecycle.sql: keep the statements identical until the legacy runner is retired.
-- Transactional DDL (`oltp` array). Idempotent. Forward-only. Depends on 108, 109 and 113.

BEGIN;

ALTER TABLE runtime.games
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS protagonist TEXT NOT NULL DEFAULT 'default',
  ADD COLUMN IF NOT EXISTS heroine TEXT,
  ADD COLUMN IF NOT EXISTS ending_id TEXT,
  ADD COLUMN IF NOT EXISTS ending_kind TEXT,
  ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS canon BOOLEAN NOT NULL DEFAULT FALSE;

-- Until now a player could hold any number of games. Keep the one played last, abandon the others, delete nothing.
UPDATE runtime.games g
   SET status = 'abandoned', ended_at = clock_timestamp()
  FROM (
    SELECT a.game_id,
           ROW_NUMBER() OVER (
             PARTITION BY a.player_id
             ORDER BY GREATEST(
                        a.created_at,
                        (SELECT MAX(p.updated_at) FROM runtime.game_dialogue_progress p WHERE p.player_id = a.player_id AND p.game_id = a.game_id),
                        (SELECT MAX(l.updated_at) FROM runtime.relationships l WHERE l.game_id = a.game_id), -- hangouts
                        (SELECT r.resolved_at FROM runtime.game_resolution r WHERE r.player_id = a.player_id AND r.game_id = a.game_id)
                      ) DESC, a.created_at DESC, a.game_id
           ) AS recency
      FROM runtime.games a
     WHERE a.status = 'active'
  ) ranked
 WHERE ranked.game_id = g.game_id AND ranked.recency > 1;

-- A kept game may already hold the flag that now ends a run (api/runtime/src/state/run-endings.ts).
UPDATE runtime.games g
   SET heroine = 'camila_santander', ending_id = 'camila_santander_lover', ending_kind = 'romance'
 WHERE g.status = 'active' AND g.ending_id IS NULL
   AND EXISTS (SELECT 1 FROM runtime.game_flags f
                WHERE f.player_id = g.player_id AND f.game_id = g.game_id AND f.flag_slug = 'camila_santander_ending_lover');

ALTER TABLE runtime.games
  DROP CONSTRAINT IF EXISTS games_status_check,
  DROP CONSTRAINT IF EXISTS games_ended_check,
  DROP CONSTRAINT IF EXISTS games_protagonist_check,
  DROP CONSTRAINT IF EXISTS games_heroine_check,
  DROP CONSTRAINT IF EXISTS games_ending_check,
  DROP CONSTRAINT IF EXISTS games_canon_check;
ALTER TABLE runtime.games
  ADD CONSTRAINT games_status_check CHECK (status IN ('active', 'completed', 'abandoned')),
  ADD CONSTRAINT games_ended_check CHECK ((status = 'active') = (ended_at IS NULL)),
  ADD CONSTRAINT games_protagonist_check CHECK (protagonist <> ''),
  ADD CONSTRAINT games_heroine_check CHECK (heroine ~ '^[a-zA-Z_][a-zA-Z0-9_]*$'),
  -- An active run may already have its ending: it is waiting for the canon choice.
  ADD CONSTRAINT games_ending_check CHECK (
    (ending_id IS NULL) = (ending_kind IS NULL)
    AND (ending_kind IS NULL OR ending_kind IN ('romance', 'friend', 'rival', 'distant', 'beyond_repair'))),
  -- IS NOT DISTINCT FROM: a plain comparison with NULL would let the CHECK pass.
  ADD CONSTRAINT games_canon_check CHECK (
    NOT canon OR (status = 'completed' AND heroine IS NOT NULL AND ending_kind IS NOT DISTINCT FROM 'romance'));

CREATE UNIQUE INDEX IF NOT EXISTS games_one_active_run_idx ON runtime.games (player_id) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS games_canon_heroine_idx ON runtime.games (player_id, heroine) WHERE canon;
CREATE UNIQUE INDEX IF NOT EXISTS games_canon_protagonist_idx ON runtime.games (player_id, protagonist) WHERE canon;

-- `canon_*` flags are derived from canon runs. NOT VALID: a row written before the prefix was reserved is kept, and
-- the reader ignores it.
ALTER TABLE runtime.game_flags DROP CONSTRAINT IF EXISTS game_flags_not_canon_check;
ALTER TABLE runtime.game_flags ADD CONSTRAINT game_flags_not_canon_check CHECK (NOT starts_with(flag_slug, 'canon_')) NOT VALID;

-- Not protagonist, player_id or created_at: those are fixed when the run starts.
GRANT UPDATE (status, heroine, ending_id, ending_kind, ended_at, canon) ON runtime.games TO runtime;

COMMIT;
