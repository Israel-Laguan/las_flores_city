-- 112: grant the `runtime` role (created by 095) the access the baseline gives it on the identity bridge tables
-- (db/migrations/oltp 004/010). The server's default pool connects as the migration role, but anything that connects
-- as `runtime` would otherwise fail with a permission error. A new migration, not an edit to 111: the legacy runner
-- skips versions it has already applied, so an edit would never reach databases that ran 111.
GRANT USAGE ON SCHEMA identity TO runtime;
GRANT SELECT, INSERT ON TABLE identity.players, identity.legacy_user_map TO runtime;
