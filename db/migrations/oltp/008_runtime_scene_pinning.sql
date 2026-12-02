-- 008: SC-507 (pinned_cast on game_resolution) & SC-506 (game_dialogue_progress cursor).
ALTER TABLE runtime.game_resolution
  ADD COLUMN IF NOT EXISTS pinned_cast JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS runtime.game_dialogue_progress (
  player_id UUID NOT NULL,
  game_id UUID NOT NULL,
  dialogue_slug TEXT NOT NULL CHECK (dialogue_slug <> ''),
  current_node_id TEXT NOT NULL CHECK (current_node_id <> ''),
  revision_id UUID NOT NULL, -- no FK to publish by design (seam stays loose)
  state JSONB NOT NULL DEFAULT '{}'::jsonb,
  stats JSONB NOT NULL DEFAULT '{}'::jsonb,
  story_beat TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (player_id, game_id, dialogue_slug),
  CONSTRAINT game_dialogue_progress_game_fk FOREIGN KEY (player_id, game_id) REFERENCES runtime.games (player_id, game_id)
);

REVOKE ALL ON TABLE runtime.game_dialogue_progress FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE runtime.game_dialogue_progress TO runtime;
ALTER TABLE runtime.game_dialogue_progress OWNER TO owner;
