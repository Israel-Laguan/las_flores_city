-- 111: identity.players + identity.legacy_user_map in the legacy las_flores DB (SC-E9 P0a).
-- The /runtime mount maps a legacy users.id to an identity.players id (PgPlayerIdentityBridge). The baseline DB gets
-- these tables from db/migrations/oltp 004/010; the legacy DB had no `identity` schema, so without this migration every
-- /runtime request would 500 here. Only the two tables the bridge touches are mirrored (no passkeys/patreon).
-- No `OWNER TO owner`: that role exists only in the baseline DB. Keep in sync with db/ until the legacy runner is retired.
CREATE SCHEMA IF NOT EXISTS identity;

CREATE TABLE IF NOT EXISTS identity.players (
  player_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  handle TEXT NOT NULL CHECK (handle ~ '^[a-z0-9_-]{3,24}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS players_handle_idx ON identity.players (handle);

CREATE TABLE IF NOT EXISTS identity.legacy_user_map (
  user_id UUID PRIMARY KEY,
  player_id UUID NOT NULL UNIQUE REFERENCES identity.players (player_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

REVOKE ALL ON SCHEMA identity FROM PUBLIC;
REVOKE ALL ON TABLE identity.players, identity.legacy_user_map FROM PUBLIC;
