// Usage: npm run publish:runtime --workspace=server   (needs DATABASE_URL and a migrated content DB)
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();
dotenv.config({ path: path.resolve(process.cwd(), '../.env') });

// Imported after dotenv: the pools read DATABASE_URL when the module loads.
const { closeConnections } = await import('@las-flores/infra');
const { publishRuntimeContent } = await import('./publishRuntime.js');

try {
  const { warnings, ...result } = await publishRuntimeContent(path.resolve(process.argv[2] ?? '../content'));
  for (const w of warnings) console.warn(`warning: ${w}`);
  console.log(result);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await closeConnections();
}
