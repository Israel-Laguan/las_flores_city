-- Baseline 017: credits (runtime.games.credits) and gig reputation (runtime.reputations) belong to the run. Where the
-- legacy tables exist, each player's are copied into their run once, and their credit ledger and reward claims get its id.
-- Mirrors server/src/database/migrations/118_run_credits.sql: keep the statements identical.

ALTER TABLE runtime.games ADD COLUMN IF NOT EXISTS credits INTEGER NOT NULL DEFAULT 100;
GRANT UPDATE (credits) ON runtime.games TO runtime;

CREATE TABLE IF NOT EXISTS runtime.reputations (
  game_id UUID NOT NULL REFERENCES runtime.games (game_id),
  faction TEXT NOT NULL CHECK (faction <> ''),
  score INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (game_id, faction)
);
REVOKE ALL ON TABLE runtime.reputations FROM PUBLIC, planning, runtime;
GRANT SELECT, INSERT, UPDATE ON runtime.reputations TO runtime;

DO $$
BEGIN
  -- Only the db/ baseline has an `owner` role holding the schema.
  IF (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'runtime') = 'owner' THEN
    ALTER TABLE runtime.reputations OWNER TO owner;
  END IF;

  -- The db/ baseline has no legacy tables until the legacy schema is there too.
  IF to_regclass('public.player_states') IS NULL OR EXISTS (SELECT 1 FROM runtime.legacy_copies WHERE part = 'credits') THEN
    RETURN;
  END IF;

  ALTER TABLE public.bank_transactions ADD COLUMN IF NOT EXISTS game_id UUID;
  ALTER TABLE public.mission_reward_claims ADD COLUMN IF NOT EXISTS game_id UUID;
  ALTER TABLE public.mission_reward_claims
    DROP CONSTRAINT IF EXISTS mission_reward_claims_claim_key_key,
    DROP CONSTRAINT IF EXISTS mission_reward_claims_claim_game_key,
    ADD CONSTRAINT mission_reward_claims_claim_game_key UNIQUE NULLS NOT DISTINCT (claim_key, game_id);

  -- The run each player sees: the active one, or else the one that ended last.
  CREATE TEMP TABLE run_of ON COMMIT DROP AS
    SELECT DISTINCT ON (m.user_id) m.user_id, g.game_id
      FROM identity.legacy_user_map m JOIN runtime.games g ON g.player_id = m.player_id
     ORDER BY m.user_id, (g.status = 'active') DESC, g.ended_at DESC, g.created_at DESC;

  UPDATE runtime.games g SET credits = ps.credits
    FROM run_of r JOIN public.player_states ps ON ps.user_id = r.user_id WHERE g.game_id = r.game_id;
  UPDATE public.bank_transactions t SET game_id = r.game_id
    FROM run_of r WHERE t.user_id = r.user_id AND t.currency_type <> 'gold_credits';
  UPDATE public.mission_reward_claims c SET game_id = r.game_id FROM run_of r WHERE c.user_id = r.user_id;
  INSERT INTO runtime.reputations (game_id, faction, score)
    SELECT r.game_id, u.faction, u.score FROM public.user_reputations u JOIN run_of r ON r.user_id = u.user_id;

  INSERT INTO runtime.legacy_copies (part) VALUES ('credits');
END
$$;
