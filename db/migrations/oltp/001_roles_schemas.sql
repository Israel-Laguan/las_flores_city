-- Baseline 001: roles + schemas. Fresh database only (db/ baseline; legacy server/ migrations untouched).
-- Roles are NOLOGIN here; `npm run migrate --workspace=db` sets LOGIN + passwords from
-- PLANNING_DB_PASSWORD / RUNTIME_DB_PASSWORD (never hard-coded). One DB per file, no database-name dispatch.
DO $$
DECLARE r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['owner', 'migrator', 'planning', 'runtime'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', r);
    END IF;
  END LOOP;
  -- migrator runs DDL as `owner` (membership, not superuser); CONNECT is parameterized, not named.
  EXECUTE 'GRANT owner TO migrator';
  -- PUBLIC has CONNECT by default; without this revoke the grant below restricts nothing.
  EXECUTE format('REVOKE CONNECT ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO planning, runtime, migrator', current_database());
END
$$;

-- Schemas are created owned by `owner` so later ownership transfers (006) never need CREATE-on-schema grants
-- or a database-level CREATE for `owner`. The runner role must be a member of `owner` (or a superuser) and hold CREATE on the database
-- (migrator is only granted CONNECT below, so provisioning must grant it CREATE if it is used as the runner).
CREATE SCHEMA IF NOT EXISTS planning AUTHORIZATION owner;
CREATE SCHEMA IF NOT EXISTS publish AUTHORIZATION owner;
CREATE SCHEMA IF NOT EXISTS runtime AUTHORIZATION owner;
CREATE SCHEMA IF NOT EXISTS identity AUTHORIZATION owner;

REVOKE ALL ON SCHEMA planning, publish, runtime, identity FROM PUBLIC;
GRANT USAGE ON SCHEMA planning TO planning;
GRANT USAGE ON SCHEMA publish TO planning, runtime;
GRANT USAGE ON SCHEMA runtime TO runtime;
GRANT USAGE ON SCHEMA identity TO runtime;

CREATE OR REPLACE FUNCTION planning._set_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Separate copy so runtime tables never depend on a planning.* object (runtime has zero planning access).
CREATE OR REPLACE FUNCTION runtime._set_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Own copy so identity.* never depends on runtime.* (runtime.* already references identity.players).
CREATE OR REPLACE FUNCTION identity._set_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
