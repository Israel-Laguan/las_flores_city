-- 117_run_location.sql
-- Where the player is belongs to the run: runtime.games.location_id, a scene id. NULL means they have not moved in this
-- run, so they are where every run starts. player_states.current_location_id is copied into each player's run once and is
-- not written afterwards; nothing is deleted. No foreign key: runtime does not depend on the legacy content tables.
-- Mirrors db/migrations/oltp/016_run_location.sql: keep the statements identical until the legacy runner is retired.
-- Transactional DDL (`oltp` array). Idempotent. Forward-only. Depends on 029, 111 and 116.

BEGIN;

ALTER TABLE runtime.games ADD COLUMN IF NOT EXISTS location_id UUID;
GRANT UPDATE (location_id) ON runtime.games TO runtime;

DO $$
BEGIN
  -- The db/ baseline has no legacy tables until the legacy schema is there too.
  IF to_regclass('public.player_states') IS NULL OR EXISTS (SELECT 1 FROM runtime.legacy_copies WHERE part = 'location') THEN
    RETURN;
  END IF;

  -- The run each player sees: the active one, or else the one that ended last. Older runs did not record where they were.
  UPDATE runtime.games g SET location_id = ps.current_location_id
    FROM public.player_states ps JOIN identity.legacy_user_map m ON m.user_id = ps.user_id
   WHERE g.game_id = (SELECT r.game_id FROM runtime.games r WHERE r.player_id = m.player_id
                       ORDER BY (r.status = 'active') DESC, r.ended_at DESC, r.created_at DESC LIMIT 1);

  INSERT INTO runtime.legacy_copies (part) VALUES ('location');
END
$$;

COMMIT;
