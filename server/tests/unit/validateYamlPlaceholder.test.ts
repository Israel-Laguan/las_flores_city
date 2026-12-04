import { afterAll, describe, expect, it } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateYAMLFile } from '../../src/content/validate.js';

// Temp dir per run (os.mkdtemp) so it never collides with other suites or real content.
const dirs: string[] = [];
afterAll(async () => { await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true }))); });

async function writeDialogue(text: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lf-placeholder-'));
  dirs.push(root);
  const dir = path.join(root, 'dialogues', 'street_encounter');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'dialogue_street_encounter.yaml');
  await fs.writeFile(file, `id: d4e5f6a7-b8c9-4d0e-1f2a-3b4c5d6e7f80
name: Street Encounter
description: A chance conversation.
start_node_id: start
nodes:
  start:
    id: start
    type: narrator
    text: '${text}'
    is_end: true
`);
  return file;
}

describe('validateYAMLFile placeholder guard', () => {
  it('rejects a dialogue node whose text is a TODO placeholder', async () => {
    const res = await validateYAMLFile(await writeDialogue('TODO: Add dialogue text'), true);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => /placeholder text \(TODO\) at nodes\.start\.text/.test(e.message))).toBe(true);
  });

  it('accepts real text', async () => {
    const res = await validateYAMLFile(await writeDialogue('A stranger asks for a moment.'), true);
    expect(res.errors.filter((e) => /placeholder/.test(e.message))).toEqual([]);
  });
});

describe('validateContentString placeholder guard', () => {
  it('rejects submitted content that still has TODO placeholder text', async () => {
    const { validateContentString } = await import('../../src/content/validate.js');
    const res = await validateContentString("id: d4e5f6a7-b8c9-4d0e-1f2a-3b4c5d6e7f80\nname: X\ndescription: 'TODO: Add description'\nstart_node_id: start\nnodes:\n  start:\n    id: start\n    type: narrator\n    text: hi\n    is_end: true\n", 'dialogue');
    expect(res.errors.some((e) => /placeholder text \(TODO\) at description/.test(e.message))).toBe(true);
  });
});
