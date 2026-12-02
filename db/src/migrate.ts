// Baseline migration runner for the fresh OLTP/OLAP databases (db/migrations/{oltp,olap}).
// Independent of the legacy server/ runner and its migration-targets.json registry: one directory per
// database makes "one file = one database" structural. Uses the existing infra pools (no new pools).
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { oltpPool, olapPool } from '@las-flores/infra';

export type MigrationTarget = 'oltp' | 'olap';

interface Client {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
  release(): void;
}

const LOCK_KEY = 'las_flores_db_baseline';
const FILE_RE = /^\d{3}_[a-z0-9_]+\.sql$/;

/** Roles that get LOGIN + a password from env after the OLTP baseline (SQL files never carry secrets). */
const ROLE_PASSWORD_ENV: Record<string, string> = { planning: 'PLANNING_DB_PASSWORD', runtime: 'RUNTIME_DB_PASSWORD' };

export async function runMigrations(
  target: MigrationTarget,
  migrationsDir: string,
  // `pool` lets tests point the runner at a scratch database; production uses the infra pools.
  { env = process.env, pool }: { env?: NodeJS.ProcessEnv; pool?: { connect(): Promise<Client> } } = {},
): Promise<{ applied: string[] }> {
  const dir = path.join(migrationsDir, target);
  const files = (await readdir(dir)).filter((f) => FILE_RE.test(f)).sort();
  const client: Client = await (pool ?? (target === 'oltp' ? oltpPool : olapPool)).connect();
  const applied: string[] = [];
  try {
    // Session-level lock: concurrent runners wait instead of racing the same DDL.
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [LOCK_KEY]);
    await client.query(`CREATE TABLE IF NOT EXISTS db_schema_migrations (
      version TEXT PRIMARY KEY, filename TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    const done = new Map<string, string>(
      (await client.query('SELECT version, checksum FROM db_schema_migrations')).rows.map((r) => [r.version, r.checksum]),
    );
    for (const file of files) {
      const version = file.slice(0, 3);
      const sql = await readFile(path.join(dir, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const prior = done.get(version);
      if (prior !== undefined) {
        if (prior !== checksum) throw new Error(`Migration ${file} changed after being applied (checksum mismatch)`);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO db_schema_migrations (version, filename, checksum) VALUES ($1, $2, $3)', [version, file, checksum]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
      applied.push(file);
    }
    if (target === 'oltp') {
      for (const [role, envName] of Object.entries(ROLE_PASSWORD_ENV)) {
        const password = env[envName];
        if (!password) continue;
        const stmt = (await client.query('SELECT format($1, $2::text, $3::text) AS s', ['ALTER ROLE %I LOGIN PASSWORD %L', role, password])).rows[0].s;
        await client.query(stmt);
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [LOCK_KEY]).catch(() => undefined);
    client.release();
  }
  return { applied };
}
