-- Dev user (no volatile gameplay columns — those go in player_states)
-- Role 'admin' has elevated admin access for development purposes.
INSERT INTO users (id, email, username, display_name, role, password_hash)
VALUES ('00000000-0000-0000-0000-000000000001', 'dev@example.com', 'devuser', 'Dev User', 'admin', '$2b$10$.Y/E52BFNQuYY96igPNPmeHk2YWCyUlohokSGVVQDv3BwzptIARi2')
ON CONFLICT (id) DO UPDATE
SET role = EXCLUDED.role;

-- Player state for dev user
INSERT INTO player_states (user_id, time_blocks, credits, gold_credits, current_location_id, current_day, story_beat, alignment)
VALUES ('00000000-0000-0000-0000-000000000001', 48, 100, 50, '550e8400-e29b-41d4-a716-446655440002', 1, 'prologue', 'neutral')
ON CONFLICT (user_id) DO NOTHING;

-- Dev user's first run, with some relationships established
WITH player AS (
  INSERT INTO identity.players (handle)
  SELECT 'u_' || left(md5(gen_random_uuid()::text), 10)
   WHERE NOT EXISTS (SELECT 1 FROM identity.legacy_user_map WHERE user_id = '00000000-0000-0000-0000-000000000001')
  RETURNING player_id
), mapped AS (
  INSERT INTO identity.legacy_user_map (user_id, player_id) SELECT '00000000-0000-0000-0000-000000000001', player_id FROM player RETURNING user_id, player_id
), run AS (
  INSERT INTO runtime.games (player_id, current_day, time_blocks, location_id, credits, story_beat)
  SELECT m.player_id, ps.current_day, 48 - ps.time_blocks, ps.current_location_id, ps.credits, ps.story_beat
    FROM mapped m JOIN player_states ps ON ps.user_id = m.user_id
  RETURNING game_id
)
INSERT INTO runtime.relationships (game_id, character_id, status, flags)
SELECT run.game_id, COALESCE(c.slug, c.id::text), 'STRANGER', jsonb_build_object('meters', jsonb_build_object('friendship', met.friendship))
  FROM run, (VALUES ('b2c3d4e5-f6a7-8901-bcde-f12345678901'::uuid, 15), ('550e8400-e29b-41d4-a716-446655440004'::uuid, 5), ('550e8400-e29b-41d4-a716-446655440001'::uuid, 10)) met(id, friendship) JOIN characters c ON c.id = met.id;

-- Entitlements
INSERT INTO user_entitlements (user_id, is_premium, is_nsfw_unlocked, patreon_tier)
VALUES ('00000000-0000-0000-0000-000000000001', true, true, 'premium')
ON CONFLICT (user_id) DO NOTHING;
