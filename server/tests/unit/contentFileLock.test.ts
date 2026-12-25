import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import express from 'express';
import request from 'supertest';
import * as yaml from 'js-yaml';

const mockQueryOLTP = jest.fn<(...args: any[]) => Promise<any>>();
jest.mock('@las-flores/infra', () => ({
  queryOLTP: (...args: any[]) => mockQueryOLTP(...args),
  invalidatePattern: async () => 0,
}));
jest.mock('../../src/services/StorageService.js', () => ({
  uploadToMinio: async (_buf: Buffer, key: string) => `https://minio.test/${key}`,
}));
jest.mock('../../src/middleware/adminAuth.js', () => ({
  authAndAdminMiddleware: (_req: any, _res: any, next: any) => next(),
}));
jest.mock('../../src/content/validate.js', () => ({ validateContent: jest.fn(), checkContentQuality: jest.fn() }));
jest.mock('../../src/content/migrate.js', () => ({ migrateContent: jest.fn() }));
let mockOnLock: ((file: string, hasEntered: () => boolean) => void) | undefined;
jest.mock('../../src/services/ContentFileLock.js', () => {
  const actual = jest.requireActual<any>('../../src/services/ContentFileLock.js');
  return {
    withContentFileLock: (target: string, fn: () => Promise<unknown>) => {
      let entered = false;
      const run = actual.withContentFileLock(target, () => { entered = true; return fn(); });
      mockOnLock?.(target, () => entered);
      return run;
    },
  };
});

import { validateContent } from '../../src/content/validate.js';
import { applyLink, rollbackFiles, writePlanItems } from '../../src/services/StoryBuilderFileWriter.js';
import { stagePlan } from '../../src/services/StoryBuilderPlanOps.js';
import { promoteToStaging, publishChosenDrafts, rollbackFromStaging } from '../../src/services/AssetPublishService.js';
import { assignAsset } from '../../src/services/ContentAssetService.js';
import { writeAssetPathsToYaml } from '../../src/services/LocalDraftService.js';
import { adminContentRouter } from '../../src/routes/admin-content.js';
import { adminContentLinkRouter } from '../../src/routes/admin-content-link.js';

const PLAN_A = '22222222-2222-4222-8222-222222222222';
const PLAN_B = '33333333-3333-4333-8333-333333333333';
const REL = 'characters/diego/char_diego.yaml';
const ORIGINAL = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Diego',
  title: 'Bartender',
  friends: ['ana'],
  portrait_urls: [{ url: 'https://minio.test/dev.png', label: 'dev' }, { url: 'https://minio.test/old.png', label: 'staging' }],
};

const app = express().use(express.json()).use(adminContentRouter).use(adminContentLinkRouter);

let tmpDir: string;
let contentDir: string;
let file: string;

const item = (overrides: any = {}): any => ({
  id: ORIGINAL.id, type: 'character', action: 'update', name: 'Diego', slug: 'diego',
  fields: { title: 'Boss' }, assetNeeds: [], dependsOn: [], ...overrides,
});
const plan = (id: string, items: any[], extra: any = {}): any => ({
  id, description: 'plan', items, links: [], status: 'approved', ...extra,
});
const read = async () => yaml.load(await fs.readFile(file, 'utf-8')) as any;
const stageUpdate = async () => {
  const results = await writePlanItems([item()], contentDir, [], [], new Map(), PLAN_A);
  expect(results[0].status).toBe('success');
};

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'content-lock-test-'));
  jest.spyOn(process, 'cwd').mockReturnValue(tmpDir);
  contentDir = path.join(tmpDir, 'content');
  file = path.join(contentDir, REL);
  await fs.mkdir(path.join(path.dirname(file), 'assets'), { recursive: true });
  await fs.writeFile(file, yaml.dump(ORIGINAL));
  await fs.writeFile(path.join(path.dirname(file), 'assets', 'diego__default.png'), 'PNG');
  jest.mocked(validateContent).mockResolvedValue({ valid: true, errors: [], warnings: [] } as any);
});

afterEach(async () => {
  jest.restoreAllMocks();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

/**
 * Runs `first` until it has read the file, then holds that read back until `second` has
 * finished, or is waiting for the file. Without a working queue, `second` commits in the
 * gap and `first` overwrites it.
 */
async function overlap(first: () => Promise<unknown>, second: () => Promise<unknown>): Promise<void> {
  const realReadFile = fs.readFile;
  let hasRead!: () => void;
  const firstRead = new Promise<void>((resolve) => { hasRead = resolve; });
  let release!: () => void;
  const secondIsBlockedOrDone = new Promise<void>((resolve) => { release = resolve; });
  let held = false;
  const spy = jest.spyOn(fs, 'readFile').mockImplementation((async (target: any, options: any) => {
    const content = await realReadFile(target, options);
    if (target === file && !held) {
      held = true;
      hasRead();
      await secondIsBlockedOrDone;
    }
    return content;
  }) as any);
  const running = first();
  await firstRead;
  // A free queue enters within microtasks, so one macrotask later "not entered" means waiting.
  mockOnLock = (target, hasEntered) => {
    if (target === file) setImmediate(() => { if (!hasEntered()) release(); });
  };
  const other = second();
  other.then(release, release);
  try {
    await Promise.all([running, other]);
  } finally {
    mockOnLock = undefined;
    spy.mockRestore();
  }
}

const writers: Array<[string, () => Promise<unknown>, (data: any) => void]> = [
  ['asset promotion', () => promoteToStaging(REL),
    (data) => expect(data.portrait_urls).toContainEqual({ url: 'https://minio.test/dev.png', label: 'staging' })],
  ['promotion rollback', () => rollbackFromStaging(REL),
    (data) => expect(data.portrait_urls).toHaveLength(1)],
  ['asset publishing', async () => {
    const needs = [{ promptType: 'biometric', targetField: 'biometric_url', status: 'chosen' }];
    mockQueryOLTP.mockResolvedValue({ rows: [{ plan_json: plan(PLAN_B, [item({ assetNeeds: needs })]) }] });
    expect((await publishChosenDrafts(PLAN_B)).errors).toEqual([]);
  }, (data) => expect(data.biometric_url).toBe('https://minio.test/biometric/diego__default.png')],
  ['asset assignment', () => assignAsset(REL, 'cover_url', 'https://minio.test/cover.png'),
    (data) => expect(data.cover_url).toBe('https://minio.test/cover.png')],
  ['draft selection', () => writeAssetPathsToYaml(item({ fields: { asset_paths: { portrait: 'new.png' } } }), '', contentDir),
    (data) => expect(data.asset_paths).toEqual({ portrait: 'new.png' })],
  ['a plan link', () => applyLink({ fromItem: ORIGINAL.id, toItem: 'luz', field: 'friends', action: 'add' } as any, [item()], contentDir, new Map(), PLAN_B),
    (data) => expect(data.friends).toEqual(['ana', 'luz'])],
  ['the content linker route', async () => request(app).post('/link').send({ contentPath: REL, fieldPath: 'friends', action: 'add', value: 'luz' }).expect(200),
    (data) => expect(data.friends).toEqual(['ana', 'luz'])],
];

describe('concurrent writers of one entity YAML', () => {
  it.each(writers)('staging does not lose %s', async (_name, write, check) => {
    await overlap(stageUpdate, write);
    const data = await read();
    expect(data.title).toBe('Boss');
    check(data);
  });

  it.each(writers)('%s does not lose staging', async (_name, write, check) => {
    await overlap(write, stageUpdate);
    const data = await read();
    expect(data.title).toBe('Boss');
    check(data);
  });

  it('a content editor save that waited for staging is refused, not written over it', async () => {
    const { version } = (await request(app).get('/file').query({ path: REL })).body.data;
    await overlap(stageUpdate, () =>
      request(app).put('/file').send({ path: REL, content: yaml.dump({ ...ORIGINAL, name: 'Edited' }), version }).expect(409));
    expect(await read()).toMatchObject({ name: 'Diego', title: 'Boss' });
  });

  it('two plans creating the same file: one is refused, not overwritten', async () => {
    await fs.rm(file);
    const create = (id: string, itemId: string, title: string) =>
      stagePlan(plan(id, [item({ id: itemId, action: 'create', fields: { title } })]), id);
    const results = await Promise.all([create(PLAN_A, PLAN_A, 'A'), create(PLAN_B, PLAN_B, 'B')]);

    expect(results.map((r) => r.success).sort()).toEqual([false, true]);
    expect((await read()).title).toBe(results[0].success ? 'A' : 'B');
  });

  it('two plans linking the same files in opposite order both finish', async () => {
    const other = item({ id: '44444444-4444-4444-8444-444444444444', name: 'Luz', slug: 'luz', action: 'create' });
    await writePlanItems([other], contentDir, [], [], new Map(), PLAN_A);
    const update = { ...other, action: 'update' };
    const results = await Promise.all([
      stagePlan(plan(PLAN_A, [item(), update]), PLAN_A),
      stagePlan(plan(PLAN_B, [update, item()]), PLAN_B),
    ]);
    expect(results.map((r) => r.success)).toEqual([true, true]);
  });

  it('a failed write does not block the next one', async () => {
    await expect(assignAsset(REL, '__proto__.x', 'x')).rejects.toThrow('Invalid field path');
    await assignAsset(REL, 'cover_url', 'ok');
    expect((await read()).cover_url).toBe('ok');
  });
});

describe('staging rollback', () => {
  /** Stages with validation failing, running `during` between the write and the rollback. */
  const stageAndFail = async (target: any, during: () => Promise<unknown> = async () => {}) => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.mocked(validateContent).mockImplementation((async () => {
      await during();
      return { valid: false, errors: [], warnings: [] };
    }) as any);
    expect((await stagePlan(target, target.id)).success).toBe(false);
  };

  it('restores the original when nothing else touched the file', async () => {
    const before = await fs.readFile(file, 'utf-8');
    const link = { fromItem: ORIGINAL.id, toItem: 'luz', field: 'friends', action: 'add' };
    // Two items on one file, then a link: the snapshot must stay the first original.
    await stageAndFail(plan(PLAN_A, [item(), item({ id: PLAN_A, fields: { title: 'Chief' } })], { links: [link] }));
    expect(await fs.readFile(file, 'utf-8')).toBe(before);
  });

  it('deletes a file it created', async () => {
    await fs.rm(file);
    await stageAndFail(plan(PLAN_A, [item({ action: 'create' })]));
    await expect(fs.access(file)).rejects.toThrow();
  });

  it('keeps an updated file that changed since staging wrote it', async () => {
    await stageAndFail(plan(PLAN_A, [item()]), () => promoteToStaging(REL));
    expect((await read()).portrait_urls).toContainEqual({ url: 'https://minio.test/dev.png', label: 'staging' });
  });

  it('keeps a created file that changed since staging wrote it', async () => {
    await fs.rm(file);
    await stageAndFail(plan(PLAN_A, [item({ action: 'create' })]), () => assignAsset(REL, 'cover_url', 'published'));
    expect((await read()).cover_url).toBe('published');
  });

  it('does not bring back a file deleted since staging wrote it', async () => {
    await stageAndFail(plan(PLAN_A, [item()]), () => fs.rm(file));
    await expect(fs.access(file)).rejects.toThrow();
  });

  it('keeps a change made between two writes of the same run', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const snapshots = new Map();
    await writePlanItems([item()], contentDir, [], [], snapshots, PLAN_A);
    await assignAsset(REL, 'cover_url', 'published');
    await applyLink({ fromItem: ORIGINAL.id, toItem: 'luz', field: 'friends', action: 'add' } as any, [item()], contentDir, snapshots, PLAN_A);
    await rollbackFiles(snapshots);
    expect((await read()).cover_url).toBe('published');
  });

  it('stays hands-off after an outside change, even if the file was deleted and written again', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const snapshots = new Map();
    const create = item({ action: 'create' });
    await fs.rm(file);
    await writePlanItems([create], contentDir, [], [], snapshots, PLAN_A);
    await assignAsset(REL, 'cover_url', 'published');
    await writePlanItems([create], contentDir, [], [], snapshots, PLAN_A);
    await fs.rm(file);
    await writePlanItems([create], contentDir, [], [], snapshots, PLAN_A);
    await rollbackFiles(snapshots);
    await expect(fs.access(file)).resolves.toBeUndefined();
  });
});
