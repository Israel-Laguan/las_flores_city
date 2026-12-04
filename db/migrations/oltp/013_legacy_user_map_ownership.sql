-- 013: ownership + PUBLIC revoke for identity.legacy_user_map (created by 010 as the migrator role).
-- Done in a new migration, not by editing 010: the runner rejects a changed checksum on applied migrations.
-- Same pattern as 009/011/012; fixes db-baseline "every object is owned by owner".
ALTER TABLE identity.legacy_user_map OWNER TO owner;
REVOKE ALL ON TABLE identity.legacy_user_map FROM PUBLIC;
GRANT SELECT, INSERT ON identity.legacy_user_map TO runtime;
