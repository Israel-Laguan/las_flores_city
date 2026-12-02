-- Baseline 005: runtime.* — player/game state. Runtime has zero access to planning.*; it reads published artifacts.
-- Folds legacy 096 (flag_state, no cross-schema FK) and 108 (games/game_flags/game_resolution).
CREATE TABLE runtime.flag_state (
  flag_slug TEXT NOT NULL,
  context_type TEXT NOT NULL DEFAULT 'global',
  context_id TEXT NOT NULL DEFAULT 'global',
  is_set BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (flag_slug, context_type, context_id)
);
CREATE INDEX flag_state_context_idx ON runtime.flag_state (context_type, context_id);
CREATE TRIGGER _update_flag_state_updated_at BEFORE UPDATE ON runtime.flag_state
  FOR EACH ROW EXECUTE FUNCTION runtime._set_updated_at();

CREATE TABLE runtime.games (
  game_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id UUID NOT NULL REFERENCES identity.players (player_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT games_player_game_key UNIQUE (player_id, game_id)
);
CREATE INDEX games_player_idx ON runtime.games (player_id);
CREATE TABLE runtime.game_flags (
  player_id UUID NOT NULL,
  game_id UUID NOT NULL,
  flag_slug TEXT NOT NULL CHECK (char_length(flag_slug) <= 256 AND flag_slug ~ '^[a-zA-Z_][a-zA-Z0-9_]*$'),
  set_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (player_id, game_id, flag_slug),
  CONSTRAINT game_flags_game_fk FOREIGN KEY (player_id, game_id) REFERENCES runtime.games (player_id, game_id)
);
CREATE TABLE runtime.game_resolution (
  player_id UUID NOT NULL,
  game_id UUID NOT NULL,
  scene_slug TEXT NOT NULL CHECK (scene_slug <> ''),
  artifact_id TEXT NOT NULL CHECK (artifact_id ~ '^[0-9a-f]{64}$'),
  revision_id UUID NOT NULL, -- no FK to publish by design (seam stays loose)
  resolved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (player_id, game_id),
  CONSTRAINT game_resolution_game_fk FOREIGN KEY (player_id, game_id) REFERENCES runtime.games (player_id, game_id)
);

-- Selective Simulation / Living Novel state (keyed by game_id; character_id/thread_id/... are content slugs).
CREATE TABLE runtime.relationships (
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
CREATE TABLE runtime.story_threads (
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
CREATE TABLE runtime.commitments (
  game_id UUID NOT NULL REFERENCES runtime.games (game_id),
  commitment_id TEXT NOT NULL CHECK (commitment_id <> ''),
  character_id TEXT NOT NULL CHECK (character_id <> ''),
  deadline_day INTEGER NOT NULL,
  scene_id TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'MET', 'MISSED', 'CANCELLED')),
  on_miss_effects JSONB NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (game_id, commitment_id)
);
CREATE INDEX commitments_pending_idx ON runtime.commitments (game_id, deadline_day) WHERE status = 'PENDING';
CREATE TABLE runtime.inbox_events (
  event_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  game_id UUID NOT NULL REFERENCES runtime.games (game_id),
  character_id TEXT NOT NULL CHECK (character_id <> ''),
  event_type TEXT NOT NULL CHECK (event_type <> ''),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  unread BOOLEAN NOT NULL DEFAULT TRUE,
  created_day INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX inbox_events_game_idx ON runtime.inbox_events (game_id, unread, event_id);
-- Player-scoped across replays: Ending Codex progress survives new games.
CREATE TABLE runtime.discovered_endings (
  player_id UUID NOT NULL REFERENCES identity.players (player_id),
  character_id TEXT NOT NULL CHECK (character_id <> ''),
  ending_id TEXT NOT NULL CHECK (ending_id <> ''),
  first_unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (player_id, character_id, ending_id)
);

CREATE TRIGGER _update_relationships_updated_at BEFORE UPDATE ON runtime.relationships
  FOR EACH ROW EXECUTE FUNCTION runtime._set_updated_at();

REVOKE ALL ON ALL TABLES IN SCHEMA runtime FROM PUBLIC;
GRANT SELECT ON runtime.flag_state TO runtime;
GRANT SELECT, INSERT, UPDATE ON runtime.flag_state TO planning; -- planning writes, runtime reads
GRANT SELECT, INSERT ON runtime.games, runtime.game_flags, runtime.discovered_endings TO runtime; -- game_flags is write-once
GRANT SELECT, INSERT, UPDATE ON runtime.game_resolution, runtime.relationships, runtime.story_threads,
  runtime.commitments, runtime.inbox_events TO runtime;
