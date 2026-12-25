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

const stage = (fields: Record<string, unknown>) => stagePlan({
  id: PLAN_ID,
  description: 'plan',
  items: [{ id: ITEM_ID, type: 'dialogue', action: 'create', name: 'Dock Talk', slug: 'dock_talk', fields, assetNeeds: [], dependsOn: [] }],
  links: [],
  status: 'approved',
} as any);
const written = async () => yaml.load(await fs.readFile(path.join(tmpDir, REL), 'utf-8')) as any;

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
