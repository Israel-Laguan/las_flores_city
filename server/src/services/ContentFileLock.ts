import path from 'node:path';

/** The last queued run per file; never rejects. */
const tails = new Map<string, Promise<void>>();

/**
 * Runs `fn` once every earlier run on the same file has finished. Every writer of
 * entity YAML under `content/` must do its whole read-modify-write in here, or it can
 * overwrite a change another writer just reported as saved.
 *
 * Not reentrant: never take a second file's lock (or the same one again) inside `fn`.
 * Holding one file at a time is what rules out deadlocks. Keep slow work such as
 * uploads outside, since it blocks every other writer of the file.
 *
 * shortcut: covers this process only. The intake-worker is the only server that writes
 * these files, but CLI scripts, git and text editors are not held back; move to a
 * Postgres advisory lock before running more than one intake process.
 */
export async function withContentFileLock<T>(fullPath: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(fullPath);
  const run = (tails.get(key) ?? Promise.resolve()).then(fn);
  const tail = run.then(() => {}, () => {});
  tails.set(key, tail);
  try {
    return await run;
  } finally {
    if (tails.get(key) === tail) tails.delete(key);
  }
}
