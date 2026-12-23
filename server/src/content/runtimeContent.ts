// SC-901: reads the shipped content/ files as runtime definitions: every dialogue, and one scene per legacy location.
// Files only, no DB; publishRuntime.ts writes the result.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createSceneDef, type DialogueDef, type SceneDef } from '@las-flores/api-contracts';
import { load } from 'js-yaml';
import { legacyDialogueToDef } from './legacyDialogueToDef.js';

type Raw = Record<string, any>;

export interface RuntimeContent {
  dialogues: DialogueDef[];
  scenes: SceneDef[];
  characterSlugs: ReadonlySet<string>;
  warnings: string[];
}

async function readYamls(dir: string): Promise<Array<{ file: string; doc: Raw }>> {
  const files = (await readdir(dir, { recursive: true })).filter((f) => f.endsWith('.yaml')).sort();
  return Promise.all(files.map(async (file) => ({ file, doc: load(await readFile(path.join(dir, file), 'utf8')) as Raw })));
}

const speaks = (dialogue: Raw, characterId: string): boolean =>
  Object.values(dialogue.nodes as Record<string, Raw>).some((n) => n.speaker_id === characterId);

export async function loadRuntimeContent(contentDir: string): Promise<RuntimeContent> {
  const [characters, trees, locations] = await Promise.all(
    ['characters', 'dialogues', 'scenes'].map((d) => readYamls(path.join(contentDir, d))),
  );
  // Same rule as the content migration: a character's slug is its folder name.
  const slugById = new Map(characters.map(({ file, doc }) => [doc.id as string, path.basename(path.dirname(file))]));
  const warnings: string[] = [];

  const dialogues = trees.map(({ file, doc }) => {
    const slug = path.basename(file, '.yaml');
    const { def, warnings: dropped } = legacyDialogueToDef(doc, slug, (id) => slugById.get(id));
    warnings.push(...dropped);
    return { doc, def };
  });
  const byId = new Map(dialogues.map((d) => [d.doc.id as string, d]));

  const placed = new Set<string>();
  const scenes = locations.map(({ file, doc }) => {
    const slug = path.basename(path.dirname(file));
    const listed = ((doc.available_dialogues ?? []) as string[]).map((id) => {
      const found = byId.get(id);
      if (!found) throw new Error(`scene '${slug}': dialogue ${id} does not exist`);
      return found;
    });
    // Legacy tries the location's own list first, then falls back to dialogues owned by the character being talked
    // to, or placed here without an owner. The client takes the first open ref, so the order is the priority.
    const present = (doc.metadata?.npcs ?? []) as string[];
    const fallback = dialogues.filter(({ doc: d }) =>
      d.character_id ? present.includes(d.character_id) && speaks(d, d.character_id) : d.scene_id === doc.id);
    const refs = [...new Set([...listed, ...fallback].map((d) => d.def.slug))];
    refs.forEach((r) => placed.add(r));
    // One scene per location, so the location's UUID is a stable identity for it.
    return createSceneDef({
      id: doc.id, slug, title: doc.name, description: doc.description, location: doc.id, dialogue_refs: refs,
    });
  });
  for (const { def } of dialogues) if (!placed.has(def.slug)) warnings.push(`${def.slug}: no location offers it, unreachable`);

  return { dialogues: dialogues.map((d) => d.def), scenes, characterSlugs: new Set(slugById.values()), warnings };
}
