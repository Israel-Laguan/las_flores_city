-- 113: Selective Simulation / Living Novel state in the legacy las_flores DB.
-- Mirrors db/migrations/oltp 005 (relationships, story_threads, commitments, inbox_events, discovered_endings)
-- and 007 (game clock). 108 only ported games/game_flags/game_resolution, so /runtime/endings, scenes (story_threads)
-- and hangout (relationships + clock) failed with "relation does not exist" on this DB.
-- No `OWNER TO owner`: that role exists only in the baseline DB. Keep in sync with db/ until the legacy runner is retired.
-- Transactional DDL (`oltp` array). Idempotent. Forward-only. Depends on 108 and 111 (identity.players).

BEGIN;

CREATE OR REPLACE FUNCTION runtime._set_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE IF NOT EXISTS runtime.relationships (
  game_id UUID NOT NULL REFERENCES runtime.games (game_id),
  character_id TEXT NOT NULL CHECK (character_id <> ''),
  trust SMALLINT NOT NULL DEFAULT 0,
  familiarity SMALLINT NOT NULL DEFAULT 0,
  alignment SMALLINT NOT NULL DEFAULT 0,
  tension SMALLINT NOT NULL DEFAULT 0,
  debt SMALLINT NOT NULL DEFAULT 0,
  visibility SMALLINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'stranger',
  posture TEXT,
  daily_vibe TEXT,
  memory JSONB NOT NULL DEFAULT '[]'::jsonb,
  flags JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_encounter_day INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (game_id, character_id)
);
CREATE TABLE IF NOT EXISTS runtime.story_threads (
  game_id UUID NOT NULL REFERENCES runtime.games (game_id),
  thread_id TEXT NOT NULL CHECK (thread_id <> ''),
  state TEXT NOT NULL DEFAULT 'DORMANT'
    CHECK (state IN ('DORMANT', 'ACTIVE', 'ESCALATING', 'CRITICAL', 'RESOLVED', 'FAILED')),
  clock INTEGER NOT NULL DEFAULT 0 CHECK (clock BETWEEN 0 AND 100),
  can_interrupt BOOLEAN NOT NULL DEFAULT FALSE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_day INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (game_id, thread_id)
);
CREATE TABLE IF NOT EXISTS runtime.commitments (
  game_id UUID NOT NULL REFERENCES runtime.games (game_id),
  commitment_id TEXT NOT NULL CHECK (commitment_id <> ''),
  character_id TEXT NOT NULL CHECK (character_id <> ''),
  deadline_day INTEGER NOT NULL,
  scene_id TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'MET', 'MISSED', 'CANCELLED')),
  on_miss_effects JSONB NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (game_id, commitment_id)
);
CREATE INDEX IF NOT EXISTS commitments_pending_idx ON runtime.commitments (game_id, deadline_day) WHERE status = 'PENDING';
CREATE TABLE IF NOT EXISTS runtime.inbox_events (
  event_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  game_id UUID NOT NULL REFERENCES runtime.games (game_id),
  character_id TEXT NOT NULL CHECK (character_id <> ''),
  event_type TEXT NOT NULL CHECK (event_type <> ''),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  unread BOOLEAN NOT NULL DEFAULT TRUE,
  created_day INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS inbox_events_game_idx ON runtime.inbox_events (game_id, unread, event_id);
-- Player-scoped across replays: Ending Codex progress survives new games.
CREATE TABLE IF NOT EXISTS runtime.discovered_endings (
  player_id UUID NOT NULL REFERENCES identity.players (player_id),
  character_id TEXT NOT NULL CHECK (character_id <> ''),
  ending_id TEXT NOT NULL CHECK (ending_id <> ''),
  first_unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (player_id, character_id, ending_id)
);

DROP TRIGGER IF EXISTS _update_relationships_updated_at ON runtime.relationships;
CREATE TRIGGER _update_relationships_updated_at BEFORE UPDATE ON runtime.relationships
  FOR EACH ROW EXECUTE FUNCTION runtime._set_updated_at();

-- 007: game clock + neglect-decay idempotency marker.
ALTER TABLE runtime.games ADD COLUMN IF NOT EXISTS current_day INT NOT NULL DEFAULT 1 CHECK (current_day >= 1);
ALTER TABLE runtime.games ADD COLUMN IF NOT EXISTS time_blocks INT NOT NULL DEFAULT 0 CHECK (time_blocks BETWEEN 0 AND 47);
ALTER TABLE runtime.relationships ADD COLUMN IF NOT EXISTS last_decay_day INT;

-- Default privileges (095) hand `runtime` ALL on new tables, so REVOKE every grantee before the
-- restricted GRANTs below (same as 108/109); otherwise runtime keeps DELETE/TRUNCATE.
REVOKE ALL ON TABLE runtime.relationships, runtime.story_threads, runtime.commitments, runtime.inbox_events,
  runtime.discovered_endings FROM PUBLIC;
REVOKE ALL ON TABLE runtime.relationships, runtime.story_threads, runtime.commitments, runtime.inbox_events,
  runtime.discovered_endings FROM las_flores;
REVOKE ALL ON TABLE runtime.relationships, runtime.story_threads, runtime.commitments, runtime.inbox_events,
  runtime.discovered_endings FROM planning;
REVOKE ALL ON TABLE runtime.relationships, runtime.story_threads, runtime.commitments, runtime.inbox_events,
  runtime.discovered_endings FROM runtime;
GRANT SELECT, INSERT ON runtime.discovered_endings TO runtime;
GRANT SELECT, INSERT, UPDATE ON runtime.relationships, runtime.story_threads, runtime.commitments, runtime.inbox_events
  TO runtime;
GRANT UPDATE (current_day, time_blocks) ON runtime.games TO runtime;

-- 095 also default-grants ALL on sequences: strip setval/nextval-tampering on the inbox_events identity sequence.
REVOKE ALL ON SEQUENCE runtime.inbox_events_event_id_seq FROM PUBLIC;
REVOKE ALL ON SEQUENCE runtime.inbox_events_event_id_seq FROM las_flores;
REVOKE ALL ON SEQUENCE runtime.inbox_events_event_id_seq FROM planning;
REVOKE ALL ON SEQUENCE runtime.inbox_events_event_id_seq FROM runtime;
GRANT USAGE ON SEQUENCE runtime.inbox_events_event_id_seq TO runtime;

COMMIT;
