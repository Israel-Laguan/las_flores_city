-- 119_run_relationships.sql
-- Relationships and message threads belong to the run: runtime.relationships, which runtime dialogue already used, and the
-- new runtime.message_threads. Both name a character by slug. user_relationships and player_sms_threads are copied into
-- each player's run once and are not written afterwards; nothing is deleted. Friendship, romance, bond and vibe go to
-- flags.meters and numeric memories to flags.memory, where runtime dialogue reads them. Debt is never negative there.
-- Mirrors db/migrations/oltp/018_run_relationships.sql: keep the statements identical until the legacy runner is retired.
-- Transactional DDL (`oltp` array). Idempotent. Forward-only. Depends on 015, 077, 102, 113 and 116.

BEGIN;

CREATE TABLE IF NOT EXISTS runtime.message_threads (
  game_id UUID NOT NULL REFERENCES runtime.games (game_id),
  character_id TEXT NOT NULL CHECK (character_id <> ''),
  current_node_id TEXT,
  chat_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  unread BOOLEAN NOT NULL DEFAULT TRUE,
  last_npc_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (game_id, character_id)
);
REVOKE ALL ON TABLE runtime.message_threads FROM PUBLIC, planning, runtime;
GRANT SELECT, INSERT, UPDATE (current_node_id, chat_history, unread, last_npc_message_at) ON runtime.message_threads TO runtime;

DO $$
BEGIN
  -- Only the db/ baseline has an `owner` role holding the schema.
  IF (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'runtime') = 'owner' THEN
    ALTER TABLE runtime.message_threads OWNER TO owner;
  END IF;

  -- The db/ baseline has no legacy tables until the legacy schema is there too.
  IF to_regclass('public.player_states') IS NULL OR EXISTS (SELECT 1 FROM runtime.legacy_copies WHERE part = 'relationships') THEN
    RETURN;
  END IF;

  -- The run each player sees: the active one, or else the one that ended last.
  CREATE TEMP TABLE run_of ON COMMIT DROP AS
    SELECT DISTINCT ON (m.user_id) m.user_id, g.game_id, g.current_day
      FROM identity.legacy_user_map m JOIN runtime.games g ON g.player_id = m.player_id
     ORDER BY m.user_id, (g.status = 'active') DESC, g.ended_at DESC, g.created_at DESC;

  -- A run that already knows the character takes the values the player saw and keeps what only the run has: memories,
  -- mood label, hangout day. Days counted in an earlier run may lie ahead of this one, so they stop at today.
  INSERT INTO runtime.relationships AS r (game_id, character_id, trust, familiarity, alignment, tension, debt, visibility,
                                          status, flags, last_encounter_day, last_decay_day)
    SELECT o.game_id, COALESCE(c.slug, c.id::text), u.trust, u.familiarity, u.alignment, u.tension, GREATEST(u.debt, 0), u.visibility,
           u.status,
           u.flags || jsonb_build_object('memory', u.memory, 'meters', jsonb_build_object(
             'friendship', u.friendship_level, 'romance', u.romance_level, 'bond', u.bond_level, 'vibe', u.daily_vibe)),
           CASE WHEN u.last_interaction_day > o.current_day THEN o.current_day ELSE u.last_interaction_day END,
           CASE WHEN u.last_decay_day > o.current_day THEN o.current_day ELSE u.last_decay_day END
      FROM public.user_relationships u JOIN run_of o ON o.user_id = u.user_id JOIN public.characters c ON c.id = u.character_id
    ON CONFLICT (game_id, character_id) DO UPDATE SET
      trust = EXCLUDED.trust, familiarity = EXCLUDED.familiarity, alignment = EXCLUDED.alignment, tension = EXCLUDED.tension,
      debt = EXCLUDED.debt, visibility = EXCLUDED.visibility, status = EXCLUDED.status, flags = r.flags || EXCLUDED.flags,
      last_encounter_day = GREATEST(r.last_encounter_day, EXCLUDED.last_encounter_day),
      last_decay_day = GREATEST(r.last_decay_day, EXCLUDED.last_decay_day);

  INSERT INTO runtime.message_threads (game_id, character_id, current_node_id, chat_history, unread, last_npc_message_at)
    SELECT o.game_id, COALESCE(c.slug, c.id::text), t.current_node_id, t.chat_history, t.unread, COALESCE(t.last_npc_message_at, t.updated_at, NOW())
      FROM public.player_sms_threads t JOIN run_of o ON o.user_id = t.user_id JOIN public.characters c ON c.id = t.character_id;

  INSERT INTO runtime.legacy_copies (part) VALUES ('relationships');
END
$$;

COMMIT;
