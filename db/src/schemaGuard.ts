// Schema guard (#164): the new databases must never grow PII columns in identity.* or server-side player AI
// keys/prompts anywhere. Pure matcher + one catalog query so it can run in unit tests and against a migrated DB.
export interface ColumnRef { table_schema: string; table_name: string; column_name: string }

const PII = /email|phone|address|real_name|full_name|^birth/i;
const AI_SECRET = /^ai_key|prompt/i;

export function findForbiddenColumns(columns: readonly ColumnRef[]): string[] {
  const hits: string[] = [];
  for (const c of columns) {
    const where = `${c.table_schema}.${c.table_name}.${c.column_name}`;
    if (c.table_schema === 'identity' && PII.test(c.column_name)) hits.push(`${where} (PII-like column in identity.*)`);
    if (AI_SECRET.test(c.column_name)) hits.push(`${where} (ai_key*/*prompt* must stay in browser IndexedDB)`);
  }
  return hits;
}

export const COLUMNS_SQL = `SELECT table_schema, table_name, column_name FROM information_schema.columns
  WHERE table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1, 2, 3`;

export async function assertSchemaClean(query: (sql: string) => Promise<{ rows: ColumnRef[] }>): Promise<void> {
  const hits = findForbiddenColumns((await query(COLUMNS_SQL)).rows);
  if (hits.length) throw new Error(`schema guard violation:\n${hits.join('\n')}`);
}
