import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import * as yaml from 'js-yaml';
import { applyLink, updateExistingFile, deepMergeFields, isWrittenByPlan, writePlanItems, type FileSnapshots } from '../../src/services/StoryBuilderFileWriter.js';

let tmpDir: string;
let contentDir: string;
const PLAN_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_PLAN_ID = '33333333-3333-4333-8333-333333333333';
const fileSnapshots: FileSnapshots = new Map();

const baseItem = (overrides: any = {}) => ({
  id: '11111111-1111-1111-1111-111111111111',
  type: 'character' as const,
  action: 'update' as const,
  name: 'Diego',
  slug: 'diego',
  fields: {},
  assetNeeds: [],
  dependsOn: [],
  ...overrides,
});

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'filewriter-test-'));
  contentDir = path.join(tmpDir, 'content');
  await fs.mkdir(contentDir, { recursive: true });
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('deepMergeFields', () => {
  it('merges known nested object keys without dropping siblings', () => {
    const target = { a: 1, metadata: { x: 1, y: 2 }, asset_paths: { portrait: 'old.png' } };
    const source = { b: 2, metadata: { y: 3, z: 4 }, asset_paths: { biometric: 'new.png' } };
    const result = deepMergeFields(target, source);
    expect(result).toEqual({
      a: 1,
      b: 2,
      metadata: { x: 1, y: 3, z: 4 },
      asset_paths: { portrait: 'old.png', biometric: 'new.png' },
    });
  });

  it('replaces arrays wholesale (e.g. nodes)', () => {
    const target = { nodes: [{ id: 'a' }] };
    const source = { nodes: [{ id: 'b' }] };
    const result = deepMergeFields(target, source);
    expect(result.nodes).toEqual([{ id: 'b' }]);
  });
});

describe('updateExistingFile', () => {
  it('deep-merges known nested keys without dropping existing data', async () => {
    const fullPath = path.join(contentDir, 'characters', 'char_diego.yaml');
    const existing = {
      id: '11111111-1111-1111-1111-111111111111',
      name: 'Diego',
      title: 'Bartender',
      metadata: { type: 'human', role: 'npc', faction: 'plaza' },
      asset_paths: { portrait: 'diego__default.png' },
    };
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, yaml.dump(existing), 'utf-8');

    const item = baseItem({
      fields: {
        title: 'Head Bartender',
        metadata: { role: 'bartender', personality: 'gruff' },
        asset_paths: { biometric: 'diego__biometric.png' },
      },
    });

    await updateExistingFile(item, fullPath, 'characters/char_diego.yaml', [], fileSnapshots, PLAN_ID);

    const written = yaml.load(await fs.readFile(fullPath, 'utf-8')) as any;
    // scalar override
    expect(written.title).toBe('Head Bartender');
    // nested merge keeps untouched sibling + applies new + override
    expect(written.metadata).toEqual({ type: 'human', role: 'bartender', faction: 'plaza', personality: 'gruff' });
    expect(written.asset_paths).toEqual({ portrait: 'diego__default.png', biometric: 'diego__biometric.png' });
  });
});

describe('provenance stamp (M54)', () => {
  const REL = 'characters/diego/char_diego.yaml';
  const read = async () => yaml.load(await fs.readFile(path.join(contentDir, REL), 'utf-8')) as any;
  const write = async (data: unknown) => {
    const fullPath = path.join(contentDir, REL);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, yaml.dump(data), 'utf-8');
  };
  const stage = async (item: any, planId = PLAN_ID) => {
    const created: string[] = [];
    const updated: string[] = [];
    const snapshots: FileSnapshots = new Map();
    const results = await writePlanItems([item], contentDir, created, updated, snapshots, planId);
    expect(results[0].status).toBe('success');
    return { created, updated, snapshots };
  };

  it('stamps created and updated files', async () => {
    await stage(baseItem({ action: 'create' }));
    const created = await read();
    expect(created.plan_id).toBe(PLAN_ID);
    expect(new Date(created.generated_at).toISOString()).toBe(created.generated_at);

    // A later plan's update takes over the stamp, whatever its fields claim.
    await stage(baseItem({ fields: { title: 'Boss', plan_id: PLAN_ID } }), OTHER_PLAN_ID);
    expect(await read()).toMatchObject({ title: 'Boss', plan_id: OTHER_PLAN_ID });
  });

  it('stamps a file only touched by a link', async () => {
    const item = baseItem();
    await write({ id: item.id, name: 'Diego' });
    const link = { fromItem: item.id, toItem: 'target', field: 'friends', action: 'add' as const };
    await applyLink(link, [item], contentDir, new Map(), PLAN_ID);
    expect(await read()).toMatchObject({ friends: ['target'], plan_id: PLAN_ID });
  });

  it('re-staging its own file is byte-identical, so the migration checksum skip still works', async () => {
    const item = baseItem({ action: 'create', fields: { title: 'Bartender' } });
    await stage(item);
    const first = await fs.readFile(path.join(contentDir, REL), 'utf-8');
    await new Promise((r) => setTimeout(r, 5));
    const second = await stage(item);
    expect(await fs.readFile(path.join(contentDir, REL), 'utf-8')).toBe(first);
    // Still reported as created: solidify migrates exactly the created files.
    expect(second.created).toEqual([REL]);
    // Rollback must restore the earlier file, not delete it.
    expect([...second.snapshots.values()]).toEqual([{ original: first, written: first }]);
  });

  it('re-staging its own file keeps later additions and applies plan edits', async () => {
    await stage(baseItem({ action: 'create', fields: { title: 'Bartender' } }));
    await write({ ...(await read()), portrait_urls: [{ url: 'http://minio/diego.png' }] });
    await stage(baseItem({ action: 'create', fields: { title: 'Head Bartender' } }));
    expect(await read()).toMatchObject({
      title: 'Head Bartender',
      portrait_urls: [{ url: 'http://minio/diego.png' }],
    });
  });

  it('re-staging ignores fields the create template drops or overrides', async () => {
    const fields = { title: null, description: 'Pours drinks', relationships: [{ name: 'Sofia' }], metadata: { type: 'human', mood: 'x' } };
    const item = baseItem({ action: 'create', fields });
    await stage(item);
    const first = await read();
    await stage(item);
    expect(await read()).toEqual(first);
  });

  it('re-staging a dialogue applies edited text and keeps hand-added nodes', async () => {
    const rel = 'dialogues/intro/dialogue_intro.yaml';
    const item = (text: string) => baseItem({
      type: 'dialogue', action: 'create', name: 'Intro', slug: 'intro', filePath: rel, fields: { text },
    });
    const file = path.join(contentDir, rel);
    await stage(item('Hello'));
    const data = yaml.load(await fs.readFile(file, 'utf-8')) as any;
    data.nodes.extra = { id: 'extra', type: 'narrator', text: 'By hand' };
    await fs.writeFile(file, yaml.dump(data), 'utf-8');

    await stage(item('Hello again'));
    const { nodes } = yaml.load(await fs.readFile(file, 'utf-8')) as any;
    expect(nodes.start).toEqual({ ...data.nodes.start, text: 'Hello again' });
    expect(nodes.extra).toEqual(data.nodes.extra);

    // Cleared text gives the template's placeholder, as on a first write.
    await stage(item(''));
    const cleared = yaml.load(await fs.readFile(file, 'utf-8')) as any;
    expect(cleared.nodes.start.text).toBe('TODO: Add dialogue text');
  });

  it('re-staging a text-only dialogue follows its start_node_id', async () => {
    const rel = 'dialogues/intro/dialogue_intro.yaml';
    const stageText = async (start_node_id: string, text: string) => {
      await stage(baseItem({
        type: 'dialogue', action: 'create', name: 'Intro', slug: 'intro', filePath: rel, fields: { text, start_node_id, nodes: {} },
      }));
      return yaml.load(await fs.readFile(path.join(contentDir, rel), 'utf-8')) as any;
    };
    await stageText('hail', 'Hello');
    expect((await stageText('hail', 'Hello again')).nodes).toEqual({ hail: { id: 'hail', type: 'narrator', text: 'Hello again', is_end: true } });
    const moved = await stageText('intro', 'Moved');
    expect(moved.start_node_id).toBe('intro');
    expect(moved.nodes.intro).toEqual({ id: 'intro', type: 'narrator', text: 'Moved', is_end: true });
  });

  it('re-staging a dialogue with authored nodes applies them, not `text`', async () => {
    const rel = 'dialogues/intro/dialogue_intro.yaml';
    const item = (line: string) => baseItem({
      type: 'dialogue', action: 'create', name: 'Intro', slug: 'intro', filePath: rel,
      fields: { text: 'Summary', nodes: { start: { id: 'start', type: 'narrator', text: line, is_end: true } } },
    });
    await stage(item('Hello'));
    await stage(item('Hello again'));
    const { nodes } = yaml.load(await fs.readFile(path.join(contentDir, rel), 'utf-8')) as any;
    expect(nodes.start.text).toBe('Hello again');
  });

  it('recognizes its own district file, which has no id', async () => {
    const rel = 'districts/harbor/district_harbor.yaml';
    const item = baseItem({ type: 'district', action: 'create', name: 'Harbor', slug: 'harbor', filePath: rel });
    await stage(item);
    expect(await isWrittenByPlan(path.join(contentDir, rel), PLAN_ID, item.id)).toBe(true);
    expect(await isWrittenByPlan(path.join(contentDir, rel), OTHER_PLAN_ID, item.id)).toBe(false);
  });

  it('treats a file with another item id as foreign, even with this plan\'s stamp', async () => {
    const item = baseItem({ action: 'create' });
    await stage(item);
    const fullPath = path.join(contentDir, REL);
    expect(await isWrittenByPlan(fullPath, PLAN_ID, item.id)).toBe(true);
    expect(await isWrittenByPlan(fullPath, PLAN_ID, 'another-item')).toBe(false);
  });
});
