-- Baseline 006: every table, sequence and function ends up owned by `owner` (runner is `migrator`, a member of `owner`, or a superuser).
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT n.nspname, c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname IN ('planning', 'publish', 'runtime', 'identity') AND c.relkind IN ('r', 'S') AND NOT EXISTS (
             SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype IN ('a', 'i'))  -- skip identity-owned sequences
  LOOP
    EXECUTE format('ALTER %s %I.%I OWNER TO owner', CASE r.relkind WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, r.nspname, r.relname);
  END LOOP;
  -- Schemas already belong to `owner` (001). Functions are created by the runner, so hand them over too
  -- (ALTER ... OWNER keeps trigger bindings intact).
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname IN ('planning', 'publish', 'runtime', 'identity')
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO owner', r.sig);
  END LOOP;
END
$$;
