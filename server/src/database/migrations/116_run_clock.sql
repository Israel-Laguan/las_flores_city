-- 116_run_clock.sql
-- The run's clock (runtime.games.current_day / time_blocks) becomes the only game clock. player_states.time_blocks and
-- current_day are copied into each player's active run once and are not written afterwards; nothing is deleted.
-- Mirrors db/migrations/oltp/015_run_clock.sql: keep the statements identical until the legacy runner is retired.
-- `runtime` already has UPDATE on every column this needs (113, 115).
-- Transactional DDL (`oltp` array). Idempotent. Forward-only. Depends on 029, 111, 113 and 115.

BEGIN;

ALTER TABLE runtime.games
  DROP CONSTRAINT IF EXISTS games_time_blocks_check,
  DROP CONSTRAINT IF EXISTS games_ending_check;
ALTER TABLE runtime.games
  -- 48 blocks used is a day with no time left: only sleep starts the next one.
  ADD CONSTRAINT games_time_blocks_check CHECK (time_blocks BETWEEN 0 AND 48),
  -- 'time_limit': the run's last day is over. It has no heroine, so games_canon_check keeps it out of canon.
  ADD CONSTRAINT games_ending_check CHECK (
    (ending_id IS NULL) = (ending_kind IS NULL)
    AND (ending_kind IS NULL OR ending_kind IN ('romance', 'friend', 'rival', 'distant', 'beyond_repair', 'time_limit')));

-- One row per kind of legacy state already copied into runs. It commits together with the copy, so a failed migration
-- starts over and a repeated one never overwrites what players did since.
CREATE TABLE IF NOT EXISTS runtime.legacy_copies (
  part TEXT PRIMARY KEY CHECK (part <> ''),
  copied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
REVOKE ALL ON TABLE runtime.legacy_copies FROM PUBLIC, planning, runtime;

DO $$
BEGIN
  -- Only the db/ baseline has an `owner` role holding the schema.
  IF (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'runtime') = 'owner' THEN
    ALTER TABLE runtime.legacy_copies OWNER TO owner;
  END IF;

  -- The db/ baseline has no legacy tables until the legacy schema is there too.
  IF to_regclass('public.player_states') IS NULL OR EXISTS (SELECT 1 FROM runtime.legacy_copies WHERE part = 'clock') THEN
    RETURN;
  END IF;

  -- Players who never opened a runtime dialogue have no identity yet. Same handle rule as PgPlayerIdentityBridge.
  WITH missing AS MATERIALIZED (
    SELECT ps.user_id, gen_random_uuid() AS player_id FROM public.player_states ps
     WHERE NOT EXISTS (SELECT 1 FROM identity.legacy_user_map m WHERE m.user_id = ps.user_id)
  ), minted AS (
    INSERT INTO identity.players (player_id, handle)
    SELECT player_id, 'u_' || left(replace(player_id::text, '-', ''), 16) FROM missing RETURNING player_id
  )
  INSERT INTO identity.legacy_user_map (user_id, player_id)
  SELECT missing.user_id, missing.player_id FROM missing JOIN minted USING (player_id);

  INSERT INTO runtime.games (player_id)
  SELECT m.player_id FROM public.player_states ps JOIN identity.legacy_user_map m ON m.user_id = ps.user_id
   WHERE NOT EXISTS (SELECT 1 FROM runtime.games g WHERE g.player_id = m.player_id AND g.status = 'active');

  -- The legacy clock is the one players see, so it wins over the run's own. It counts blocks REMAINING, the run counts
  -- blocks used. Days stored with the run move along, or the jump would read as weeks of neglect and missed promises.
  -- A run that already has its ending keeps the day it ended on.
  WITH clocks AS MATERIALIZED (
    SELECT g.game_id, GREATEST(ps.current_day, 1) AS day, 48 - ps.time_blocks AS used,
           GREATEST(ps.current_day, 1) - g.current_day AS shift
      FROM public.player_states ps
      JOIN identity.legacy_user_map m ON m.user_id = ps.user_id
      JOIN runtime.games g ON g.player_id = m.player_id AND g.status = 'active' AND g.ending_id IS NULL
  ), relationships AS (
    UPDATE runtime.relationships r
       SET last_encounter_day = r.last_encounter_day + c.shift, last_decay_day = r.last_decay_day + c.shift
      FROM clocks c WHERE r.game_id = c.game_id AND c.shift <> 0
  ), commitments AS (
    UPDATE runtime.commitments k SET deadline_day = k.deadline_day + c.shift
      FROM clocks c WHERE k.game_id = c.game_id AND c.shift <> 0 AND k.status = 'PENDING'
  )
  UPDATE runtime.games g SET current_day = c.day, time_blocks = c.used FROM clocks c WHERE g.game_id = c.game_id;

  INSERT INTO runtime.legacy_copies (part) VALUES ('clock');
END
$$;

COMMIT;
