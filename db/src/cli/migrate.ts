// Usage: npm run migrate --workspace=db [oltp|olap|both]   (needs DATABASE_URL / ANALYTICS_DATABASE_URL)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeConnections } from '@las-flores/infra';
import { runMigrations, type MigrationTarget } from '../migrate.js';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');
const arg = process.argv[2] ?? 'both';
if (!['oltp', 'olap', 'both'].includes(arg)) throw new Error(`unknown target "${arg}" (oltp|olap|both)`);
const targets: MigrationTarget[] = arg === 'both' ? ['oltp', 'olap'] : [arg as MigrationTarget];

try {
  for (const t of targets) console.log(t, (await runMigrations(t, dir)).applied);
} finally {
  await closeConnections(); // oltpPool.end() on the lazy Proxy loses its receiver and never settles
}
