-- 109_runtime_scene_pinning.sql
-- SC-507 (pinned_cast on runtime.game_resolution) & SC-506 (runtime.game_dialogue_progress).
-- Transactional DDL for the OLTP database. Idempotent. Forward-only. Depends on 108.

ALTER TABLE runtime.game_resolution
  ADD COLUMN IF NOT EXISTS pinned_cast JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS runtime.game_dialogue_progress (
  player_id UUID NOT NULL,
  game_id UUID NOT NULL,
  dialogue_slug TEXT NOT NULL CHECK (dialogue_slug <> ''),
  current_node_id TEXT NOT NULL CHECK (current_node_id <> ''),
  revision_id UUID NOT NULL,
  state JSONB NOT NULL DEFAULT '{}'::jsonb,
  stats JSONB NOT NULL DEFAULT '{}'::jsonb,
  story_beat TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (player_id, game_id, dialogue_slug),
  CONSTRAINT game_dialogue_progress_game_fk FOREIGN KEY (player_id, game_id) REFERENCES runtime.games (player_id, game_id)
);

REVOKE ALL ON TABLE runtime.game_dialogue_progress FROM PUBLIC;
REVOKE ALL ON TABLE runtime.game_dialogue_progress FROM las_flores;
REVOKE ALL ON TABLE runtime.game_dialogue_progress FROM planning;
REVOKE ALL ON TABLE runtime.game_dialogue_progress FROM runtime;

GRANT SELECT, INSERT, UPDATE ON TABLE runtime.game_dialogue_progress TO runtime;
