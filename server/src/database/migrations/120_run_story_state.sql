-- 120_run_story_state.sql
-- Alignment, story beat, state, stats and flags belong to the run: columns on runtime.games, and the existing
-- runtime.game_flags. A new run starts neutral, with no beat reached and nothing set. The player_states columns are copied
-- into each player's run once and are not written afterwards; nothing is deleted. The copies of state, stats and beat that
-- every runtime.game_dialogue_progress row held are read here for the last time.
-- Mirrors db/migrations/oltp/019_run_story_state.sql: keep the statements identical until the legacy runner is retired.
-- Transactional DDL (`oltp` array). Idempotent. Forward-only. Depends on 029, 056, 109, 111, 114 and 116.

BEGIN;

ALTER TABLE runtime.games
  ADD COLUMN IF NOT EXISTS alignment TEXT NOT NULL DEFAULT 'neutral',
  ADD COLUMN IF NOT EXISTS story_beat TEXT,
  ADD COLUMN IF NOT EXISTS state JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS stats JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE runtime.games DROP CONSTRAINT IF EXISTS games_alignment_check;
ALTER TABLE runtime.games ADD CONSTRAINT games_alignment_check CHECK (alignment IN ('neutral', 'loyalist', 'fugitive'));
GRANT UPDATE (alignment, story_beat, state, stats) ON runtime.games TO runtime;

DO $$
BEGIN
  -- Every run, finished ones too: its newest progress row held the current values (migration 114 / db 013).
  IF NOT EXISTS (SELECT 1 FROM runtime.legacy_copies WHERE part = 'dialogue_vars') THEN
    UPDATE runtime.games g SET state = p.state, stats = p.stats, story_beat = p.story_beat
      FROM (SELECT DISTINCT ON (player_id, game_id) player_id, game_id, state, stats, story_beat
              FROM runtime.game_dialogue_progress ORDER BY player_id, game_id, updated_at DESC, dialogue_slug DESC) p
     WHERE g.player_id = p.player_id AND g.game_id = p.game_id;
    INSERT INTO runtime.legacy_copies (part) VALUES ('dialogue_vars');
  END IF;

  -- The db/ baseline has no legacy tables until the legacy schema is there too.
  IF to_regclass('public.player_states') IS NULL OR EXISTS (SELECT 1 FROM runtime.legacy_copies WHERE part = 'story') THEN
    RETURN;
  END IF;

  -- The run each player sees: the active one, or else the one that ended last.
  CREATE TEMP TABLE run_of ON COMMIT DROP AS
    SELECT DISTINCT ON (m.user_id) m.user_id, g.player_id, g.game_id
      FROM identity.legacy_user_map m JOIN runtime.games g ON g.player_id = m.player_id
     ORDER BY m.user_id, (g.status = 'active') DESC, g.ended_at DESC, g.created_at DESC;

  -- The values the player saw win, key by key. 'prologue' is only the old default, so it does not undo a beat.
  UPDATE runtime.games g
     SET alignment = ps.alignment, story_beat = COALESCE(NULLIF(ps.story_beat, 'prologue'), g.story_beat),
         state = g.state || ps.state, stats = g.stats || ps.stats
    FROM run_of r JOIN public.player_states ps ON ps.user_id = r.user_id WHERE g.game_id = r.game_id;

  -- Old ending flags stay behind: players could set flags themselves until #214, and in a run such a flag is proof of
  -- its ending. The flags that close the ending scenes stay behind with them, so those scenes can be played again.
  -- `canon_` flags are derived, never stored.
  INSERT INTO runtime.game_flags (player_id, game_id, flag_slug)
    SELECT r.player_id, r.game_id, f.key
      FROM run_of r JOIN public.player_states ps ON ps.user_id = r.user_id CROSS JOIN LATERAL jsonb_each(ps.flags) f
     WHERE f.value = 'true'::jsonb AND f.key ~ '^[a-zA-Z_][a-zA-Z0-9_]{0,255}$' AND NOT starts_with(f.key, 'canon_')
       AND f.key !~ '_endings?_'
       AND f.key NOT IN ('camila_santander_epilogue_done', 'layla_relationship_resolved', 'wen_relationship_resolved')
    ON CONFLICT DO NOTHING;

  INSERT INTO runtime.legacy_copies (part) VALUES ('story');
END
$$;

COMMIT;
