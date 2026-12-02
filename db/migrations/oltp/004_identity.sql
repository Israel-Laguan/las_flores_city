-- Baseline 004: identity.* — zero-PII passkey identity. A handle is a public pseudonym, not a real name.
-- No email/phone/address/real_name/full_name/birth* columns, and no player AI keys or prompts server-side
-- (those stay in browser IndexedDB). Enforced by db/tests/schemaGuard.test.ts.
CREATE TABLE identity.players (
  player_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  handle TEXT NOT NULL CHECK (handle ~ '^[a-z0-9_-]{3,24}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX players_handle_idx ON identity.players (handle);

CREATE TABLE identity.passkeys (
  credential_id BYTEA PRIMARY KEY,
  player_id UUID NOT NULL REFERENCES identity.players (player_id),
  public_key BYTEA NOT NULL,
  sign_count BIGINT NOT NULL,
  transports TEXT[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ
);
CREATE INDEX passkeys_player_idx ON identity.passkeys (player_id);

-- Patreon stays a separate linked entitlement keyed by player_id (never part of the identity row).
CREATE TABLE identity.patreon_entitlements (
  player_id UUID PRIMARY KEY REFERENCES identity.players (player_id),
  patreon_member_id TEXT NOT NULL UNIQUE,
  tier TEXT,
  linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TRIGGER _update_patreon_entitlements_updated_at BEFORE UPDATE ON identity.patreon_entitlements
  FOR EACH ROW EXECUTE FUNCTION identity._set_updated_at();

REVOKE ALL ON ALL TABLES IN SCHEMA identity FROM PUBLIC;
GRANT SELECT, INSERT ON identity.players TO runtime;
GRANT SELECT, INSERT, UPDATE ON identity.passkeys, identity.patreon_entitlements TO runtime;
