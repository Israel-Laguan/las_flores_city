-- Baseline 006: every object ends up owned by `owner` (run via `migrator`, a member of `owner`).
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT n.nspname, c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname IN ('planning', 'publish', 'runtime', 'identity') AND c.relkind IN ('r', 'S') AND NOT EXISTS (
             SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype IN ('a', 'i'))  -- skip identity-owned sequences
  LOOP
    EXECUTE format('ALTER %s %I.%I OWNER TO owner', CASE r.relkind WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, r.nspname, r.relname);
  END LOOP;
  EXECUTE 'ALTER SCHEMA planning OWNER TO owner';
  EXECUTE 'ALTER SCHEMA publish OWNER TO owner';
  EXECUTE 'ALTER SCHEMA runtime OWNER TO owner';
  EXECUTE 'ALTER SCHEMA identity OWNER TO owner';
END
$$;
