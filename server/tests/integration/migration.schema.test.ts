/**
 * Migration schema-integrity tests (derived from scripts/validate-milestones.sh).
 *
 * Verifies that milestone-specific database changes are correctly applied:
 * - Migration 049/050/051 recorded in schema_migrations
 * - content_plans (legacy, still present) and planning.plans (110): CHECK allows 7+ status values
 * - verification_report column on both
 * - scenes.background_urls and locations.image_urls columns
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import pg from 'pg';

const { Pool } = pg;

describe('Milestone schema-integrity checks', () => {
  let pool: pg.Pool;

  beforeAll(() => {
    pool = new Pool({
      connectionString:
        process.env.DATABASE_URL ||
        'postgresql://las_flores:las_flores_dev_password@localhost:5434/las_flores',
      connectionTimeoutMillis: 5000,
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  it('M02: Migration 049 is recorded in schema_migrations', async () => {
    const result = await pool.query(
      "SELECT COUNT(*) FROM schema_migrations WHERE version = '049';",
    );
    expect(parseInt(result.rows[0].count, 10)).toBeGreaterThanOrEqual(1);
  });

  it('M02: Migration 050 is recorded in schema_migrations', async () => {
    const result = await pool.query(
      "SELECT COUNT(*) FROM schema_migrations WHERE version = '050';",
    );
    expect(parseInt(result.rows[0].count, 10)).toBeGreaterThanOrEqual(1);
  });

  it('M07: Migration 051 is recorded in schema_migrations', async () => {
    const result = await pool.query(
      "SELECT COUNT(*) FROM schema_migrations WHERE version = '051';",
    );
    expect(parseInt(result.rows[0].count, 10)).toBeGreaterThanOrEqual(1);
  });

  // Legacy public.content_plans still exists (110 does not drop it), so keep asserting it alongside planning.plans.
  const TABLES = [
    { label: 'content_plans (legacy)', schema: 'public', table: 'content_plans', constraint: 'content_plans_status_check' },
    { label: 'planning.plans', schema: 'planning', table: 'plans', constraint: 'plans_status_check' },
  ];

  for (const t of TABLES) {
    it(`M02: ${t.label} CHECK constraint allows 7+ status values`, async () => {
      const result = await pool.query(
        'SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = $1 AND conrelid = $2::regclass',
        [t.constraint, `${t.schema}.${t.table}`],
      );
      expect(result.rows.length).toBe(1);
      const constraintDef = result.rows[0].pg_get_constraintdef as string;
      const valueMatches = constraintDef.match(/'[^']+'/g);
      expect(valueMatches?.length ?? 0).toBeGreaterThanOrEqual(7);
    });

    it(`M05: ${t.label}.verification_report column exists`, async () => {
      const result = await pool.query(
        "SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND column_name = 'verification_report'",
        [t.schema, t.table],
      );
      expect(result.rowCount).toBeGreaterThanOrEqual(1);
    });
  }

  it('M07: scenes.background_urls column exists', async () => {
    const result = await pool.query(
      "SELECT 1 FROM information_schema.columns WHERE table_name = 'scenes' AND column_name = 'background_urls'",
    );
    expect(result.rowCount).toBeGreaterThanOrEqual(1);
  });

  it('M07: scenes.image_urls column exists', async () => {
    const result = await pool.query(
      "SELECT 1 FROM information_schema.columns WHERE table_name = 'scenes' AND column_name = 'image_urls'",
    );
    expect(result.rowCount).toBeGreaterThanOrEqual(1);
  });
});