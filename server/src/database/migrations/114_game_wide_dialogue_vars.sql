-- 114_game_wide_dialogue_vars.sql
-- Dialogue state, stats and story beat became game-wide: the newest progress row of a game is read as its complete set.
-- Rows written before that hold only their own dialogue's values, so fold the older rows into the newest one.
-- A key present in several rows keeps its newest value. Later writes already carry every key, so re-running is a no-op.
-- Transactional DML (`oltp` array). Forward-only. Depends on 109.

UPDATE runtime.game_dialogue_progress p
   SET state = m.state, stats = m.stats, story_beat = m.story_beat
  FROM (
    SELECT g.player_id, g.game_id,
           (array_agg(g.dialogue_slug ORDER BY g.updated_at DESC, g.dialogue_slug DESC))[1] AS newest,
           (array_agg(g.story_beat ORDER BY g.updated_at DESC, g.dialogue_slug DESC)
             FILTER (WHERE g.story_beat IS NOT NULL))[1] AS story_beat,
           (SELECT COALESCE(jsonb_object_agg(e.key, e.value ORDER BY r.updated_at, r.dialogue_slug), '{}'::jsonb)
              FROM runtime.game_dialogue_progress r, jsonb_each(r.state) e
             WHERE r.player_id = g.player_id AND r.game_id = g.game_id) AS state,
           (SELECT COALESCE(jsonb_object_agg(e.key, e.value ORDER BY r.updated_at, r.dialogue_slug), '{}'::jsonb)
              FROM runtime.game_dialogue_progress r, jsonb_each(r.stats) e
             WHERE r.player_id = g.player_id AND r.game_id = g.game_id) AS stats
      FROM runtime.game_dialogue_progress g
     GROUP BY g.player_id, g.game_id
    HAVING COUNT(*) > 1
  ) m
 WHERE p.player_id = m.player_id AND p.game_id = m.game_id AND p.dialogue_slug = m.newest;
