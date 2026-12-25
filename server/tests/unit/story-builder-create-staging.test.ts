import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import * as yaml from 'js-yaml';

// Unlike story-builder-conflicts.test.ts, content validation is real here; only the DB and cache are stubbed.
jest.mock('@las-flores/infra', () => ({
  queryOLTP: async () => ({ rows: [] }),
  getCache: async () => null,
}));
jest.mock('../../src/content/migrate.js', () => ({ migrateContent: jest.fn() }));
jest.mock('../../src/services/Neo4jClient.js', () => ({ isNeo4jEnabled: () => false, runNeo4jTransaction: jest.fn() }));
jest.mock('../../src/services/GraphDeltaService.js', () => ({ applyDelta: jest.fn(), preflightDeltas: jest.fn() }));
jest.mock('../../src/services/StoryBuilderLore.js', () => ({
  resolveContentDir: () => (globalThis as any).__dialogueContentDir,
  generateLoreStubs: async () => [],
}));
jest.mock('../../src/services/PromptFileGenerator.js', () => ({ generatePromptFiles: async () => [] }));

import { stagePlan } from '../../src/services/StoryBuilderPlanOps.js';

// Synthetic ids private to this file.
const PLAN_ID = 'd1a10600-0000-4000-8000-000000000001';
const ITEM_ID = 'd1a10600-0000-4000-8000-000000000002';
const CHARACTER_ID = 'd1a10600-0000-4000-8000-000000000003';
const REL = 'dialogues/dock_talk/dialogue_dock_talk.yaml';

const NODES = {
  hail: {
    id: 'hail', type: 'narrator', text: 'A deckhand waves you over.',
    choices: [{ id: 'go', text: 'Walk up', next_node_id: 'bye' }],
  },
  bye: { id: 'bye', type: 'narrator', text: 'The ferry horn cuts you off.', is_end: true },
};

let tmpDir: string;

const stage = (fields: Record<string, unknown>, type = 'dialogue') => stagePlan({
  id: PLAN_ID,
  description: 'plan',
  items: [{ id: ITEM_ID, type, action: 'create', name: 'Dock Talk', slug: 'dock_talk', fields, assetNeeds: [], dependsOn: [] }],
  links: [],
  status: 'approved',
} as any);
const written = async (rel = REL) => yaml.load(await fs.readFile(path.join(tmpDir, rel), 'utf-8')) as any;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dialogue-staging-'));
  (globalThis as any).__dialogueContentDir = tmpDir;
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('stagePlan with a create-dialogue item', () => {
  it('stages description + text', async () => {
    expect(await stage({ description: 'A chat', text: 'Hello.' })).toMatchObject({ success: true, validationErrors: [] });
    expect((await written()).nodes.start.text).toBe('Hello.');
  });

  it('stages text with an empty node map and a custom start node', async () => {
    expect(await stage({ description: 'A chat', text: 'Hello.', start_node_id: 'intro', nodes: {} })).toMatchObject({ success: true, validationErrors: [] });
    expect((await written()).nodes).toEqual({ intro: { id: 'intro', type: 'narrator', text: 'Hello.', is_end: true } });
  });

  it('stages authored nodes and dialogue links', async () => {
    const fields = {
      description: 'A chat', text: 'Unused summary', start_node_id: 'hail', nodes: NODES,
      character_id: CHARACTER_ID, dialogue_scope: 'scene', metadata: { tone: 'dry' },
    };
    expect(await stage(fields)).toMatchObject({ success: true, validationErrors: [] });
    const { text: _unused, ...authored } = fields;
    expect(await written()).toMatchObject(authored);
  });

  it.each([
    ['no text or nodes', { description: 'A chat' }, 'placeholder text (TODO) at nodes.start.text'],
    ['a TODO inside authored nodes', { description: 'A chat', start_node_id: 'bye', nodes: { bye: { ...NODES.bye, text: 'TODO: ending' } } }, 'placeholder text (TODO) at nodes.bye.text'],
    ['a start node that does not exist', { description: 'A chat', nodes: NODES }, 'start_node_id "start" is not in nodes'],
  ])('rejects %s and leaves no file', async (_name, fields, message) => {
    const result = await stage(fields);
    expect(result.success).toBe(false);
    expect(result.validationErrors.join('\n')).toContain(message);
    await expect(fs.access(path.join(tmpDir, REL))).rejects.toThrow();
  });
});

describe('stagePlan with other create items', () => {
  const GIG = { description: 'Haul crates', time_block_cost: 4, credit_payout: 80 };
  const cases: Array<[string, string, Record<string, unknown>, Record<string, unknown>]> = [
    ['gig', 'gigs/dock_talk/dock_talk.yaml', { ...GIG, location_restriction_id: CHARACTER_ID }, { id: ITEM_ID, title: 'Dock Talk' }],
    ['vault', 'vault/dock_talk/dock_talk.yaml', { description: 'A key', item_type: 'clue', mission_id: CHARACTER_ID }, { id: ITEM_ID, title: 'Dock Talk' }],
    ['shop_item', 'shop/dock_talk/dock_talk.yaml', { description: 'A jacket', item_type: 'character_skin', price: 0, currency_type: 'gold_credits', is_active: false }, { id: ITEM_ID, name: 'Dock Talk' }],
    ['story_beat', 'story_beats/dock_talk/story_beat_dock_talk.yaml', { description: 'They meet', metadata: { order: 700, location: 'docks' } }, { id: 'dock_talk', name: 'Dock Talk' }],
    ['overlay', 'overlays/dock_talk/overlay_dock_talk.yaml', {
      description: 'Rainy variant', target_tree_id: CHARACTER_ID, mission_id: CHARACTER_ID, nodes: NODES, is_nsfw: true, priority: 3,
      conditions: { flag: 'rain' }, modifications: [{ node_id: 'bye', action: 'modify_text', data: { text: 'Bye.' } }],
    }, { id: ITEM_ID }],
  ];

  it.each(cases)('stages a %s, and re-stages it with edits', async (type, rel, fields, identity) => {
    expect(await stage(fields, type)).toMatchObject({ success: true, validationErrors: [] });
    expect(await written(rel)).toMatchObject({ ...fields, ...identity });

    expect(await stage({ ...fields, description: 'Edited' }, type)).toMatchObject({ success: true, validationErrors: [] });
    expect(await written(rel)).toMatchObject({ ...fields, ...identity, description: 'Edited' });
  });

  it.each([[null], ['']])('stages a vault item whose image URLs are %j', async (url) => {
    const fields = { description: 'A key', item_type: 'clue', thumbnail_url: url, media_path: url };
    expect(await stage(fields, 'vault')).toMatchObject({ success: true, validationErrors: [] });
  });

  it.each([
    ['gig', { description: 'd' }, 'placeholder text (TODO) at time_block_cost'],
    ['gig', { ...GIG, time_block_cost: 99 }, 'time_block_cost'],
    ['vault', { description: 'd' }, 'placeholder text (TODO) at item_type'],
    ['vault', { description: 'd', item_type: 'clue', thumbnail_url: 'not a url' }, 'thumbnail_url'],
    ['shop_item', { description: 'd', item_type: 'ui_theme' }, 'placeholder text (TODO) at price'],
    ['story_beat', { description: 'd' }, 'metadata.order'],
  ])('rejects a %s with missing or bad values (%j)', async (type, fields, message) => {
    const result = await stage(fields, type);
    expect(result.success).toBe(false);
    expect(result.validationErrors.join('\n')).toContain(message);
  });

  it('rejects a story beat whose order another beat uses', async () => {
    await fs.writeFile(path.join(tmpDir, 'story_beats.yaml'), yaml.dump({ beats: [{ slug: 'prologue', label: 'P', order: 7, description: 'd' }] }));
    const result = await stage({ description: 'd', metadata: { order: 7 } }, 'story_beat');
    expect(result.success).toBe(false);
    expect(result.validationErrors.join('\n')).toContain('order 7 is already used by "prologue"');
  });
});
