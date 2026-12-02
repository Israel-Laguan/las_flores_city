// Usage: npm run import:content --workspace=db [contentDir] [--dry-run]   (needs DATABASE_URL)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeConnections } from '@las-flores/infra';
import { importContent } from '../importer/importContent.js';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const contentDir = path.resolve(args.find((a) => !a.startsWith('--')) ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../content'));

try {
  console.log(await importContent(contentDir, { dryRun }));
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await closeConnections();
}
