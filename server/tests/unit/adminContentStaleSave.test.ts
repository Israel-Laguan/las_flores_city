import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import express from 'express';
import request from 'supertest';
import * as yaml from 'js-yaml';

const mockCache = new Map<string, unknown>();
jest.mock('@las-flores/infra', () => ({
  getCache: async (key: string) => mockCache.get(key) ?? null,
  setCache: async (key: string, value: unknown) => { mockCache.set(key, value); },
  invalidatePattern: async () => { mockCache.clear(); return 0; },
}));
jest.mock('../../src/middleware/adminAuth.js', () => ({
  authAndAdminMiddleware: (_req: any, _res: any, next: any) => next(),
}));
jest.mock('../../src/content/validate.js', () => ({ validateContent: jest.fn(), checkContentQuality: jest.fn() }));
jest.mock('../../src/content/migrate.js', () => ({ migrateContent: jest.fn() }));

import { adminContentRouter } from '../../src/routes/admin-content.js';
import { adminContentResolverRouter } from '../../src/routes/admin-content-resolver.js';

const REL = 'characters/diego/char_diego.yaml';
const ID = '11111111-1111-4111-8111-111111111111';
const app = express().use(express.json()).use(adminContentRouter).use(adminContentResolverRouter);

let tmpDir: string;
let file: string;

const doc = (name: string) => yaml.dump({ id: ID, name });
const loaders: Array<[string, string]> = [
  ['GET /file', `/file?path=${encodeURIComponent(REL)}`],
  ['GET /by-id', `/by-id?type=character&id=${ID}`],
];
const load = async (url: string) => (await request(app).get(url).expect(200)).body.data;
const save = async (content: string, version?: unknown, rel = REL) =>
  request(app).put('/file').send({ path: rel, content, version });

beforeEach(async () => {
  mockCache.clear();
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stale-save-test-'));
  jest.spyOn(process, 'cwd').mockReturnValue(tmpDir);
  file = path.join(tmpDir, 'content', REL);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, doc('Diego'));
});

afterEach(async () => {
  jest.restoreAllMocks();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe.each(loaders)('PUT /file with the version from %s', (_name, url) => {
  it('saves a current page, and again with the version that save returned', async () => {
    const first = await save(doc('First'), (await load(url)).version);
    expect(first.status).toBe(200);
    expect((await save(doc('Second'), first.body.data.version)).status).toBe(200);
    expect(await fs.readFile(file, 'utf-8')).toBe(doc('Second'));
  });

  it('answers 409 and writes nothing when the file changed; a reload then saves', async () => {
    const { version } = await load(url);
    await fs.writeFile(file, doc('Staged'));

    const stale = await save(doc('Stale'), version);
    expect(stale.status).toBe(409);
    expect(stale.body.error).toMatch(/changed since you opened it/);
    expect(await fs.readFile(file, 'utf-8')).toBe(doc('Staged'));
    expect(await fs.readdir(path.dirname(file))).toEqual(['char_diego.yaml']);

    expect((await save(doc('Merged'), (await load(url)).version)).status).toBe(200);
  });
});

describe('PUT /file version edge cases', () => {
  it('lets only one of two pages with the same version save', async () => {
    const { version } = await load(loaders[0][1]);
    const results = await Promise.all([save(doc('A'), version), save(doc('B'), version)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('creates a new file without a version, but never replaces one without it', async () => {
    const rel = 'characters/luz/char_luz.yaml';
    expect((await save(doc('Luz'), undefined, rel)).status).toBe(200);
    expect((await save(doc('Other'), undefined, rel)).status).toBe(409);
    expect((await save(doc('Other'), undefined)).status).toBe(409);
  });

  it('does not bring back a file deleted since it was opened', async () => {
    const { version } = await load(loaders[0][1]);
    await fs.rm(file);
    expect((await save(doc('Ghost'), version)).status).toBe(409);
    await expect(fs.access(file)).rejects.toThrow();
  });
});
