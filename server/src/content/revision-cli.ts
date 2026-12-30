// Usage (needs DATABASE_URL):
//   npm run revision:export --workspace=server -- <file> [revisionId]   the live revision unless an id is given
//   npm run revision:import --workspace=server -- <file>
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();
dotenv.config({ path: path.resolve(process.cwd(), '../.env') });

// Imported after dotenv: the pools read DATABASE_URL when the module loads.
const { closeConnections } = await import('@las-flores/infra');
const { exportRevision, importRevision } = await import('./revisionBundle.js');

const [command, file, revisionId] = process.argv.slice(2);
try {
  if (!file || (command !== 'export' && command !== 'import')) throw new Error('usage: revision-cli <export|import> <file> [revisionId]');
  // npm runs this in server/, so resolve against the folder the user is in.
  const target = path.resolve(process.env.INIT_CWD ?? '', file);
  if (command === 'export') {
    const bundle = await exportRevision(revisionId);
    await writeFile(target, JSON.stringify(bundle));
    console.log({ file: target, revisionId: bundle.revision_id, artifacts: bundle.records.length });
  } else {
    console.log(await importRevision(JSON.parse(await readFile(target, 'utf8'))));
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await closeConnections();
}
