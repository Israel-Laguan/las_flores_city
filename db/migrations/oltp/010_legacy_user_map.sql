-- Baseline 010: bridge legacy users.id -> identity.players so /runtime can serve legacy-authenticated callers
-- (spike RUNTIME_PLAYER_IDENTITY_BRIDGE, option A). No FK on user_id: legacy users live in another database.
-- Holds opaque ids only; generated handles are `u_<hex>` and never derive from email/username.
CREATE TABLE identity.legacy_user_map (
  user_id UUID PRIMARY KEY,
  player_id UUID NOT NULL UNIQUE REFERENCES identity.players (player_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
GRANT SELECT, INSERT ON identity.legacy_user_map TO runtime;
