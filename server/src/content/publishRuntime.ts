// SC-901: publishes content/ to the runtime as ONE revision. A revision is the complete set the runtime can see, so it
// also carries everything authored through intake (planning scenes, overlays, personality pools).
// Needs a migrated content DB: characters, locations and district weather are read from it.
import { manifestHash, type RevisionId } from '@las-flores/api-contracts';
import {
  InMemoryDialogueRepository, compileDialogues, compilePools, compileScenes, manifestFromRecords,
} from '@las-flores/api-planning';
import {
  PgCharacterPoolRepository, PgContentLookup, PgPersonalityPoolRepository, PgRevisionRepository,
  PgSceneDefRepository, PgSceneOverlayRepository,
} from '@las-flores/db';
import { loadRuntimeContent, type RuntimeContent } from './runtimeContent.js';

export interface PublishRuntimeResult {
  status: 'published' | 'unchanged';
  revisionId: RevisionId;
  previous: RevisionId | null;
  scenes: number;
  dialogues: number;
  warnings: string[];
}

export async function publishRuntimeContent(contentDir: string, note = 'content publish'): Promise<PublishRuntimeResult> {
  return publishRuntime(await loadRuntimeContent(contentDir), note);
}

export async function publishRuntime(input: RuntimeContent, note: string): Promise<PublishRuntimeResult> {
  const revisions = new PgRevisionRepository();
  // Read before compiling: if someone else publishes meanwhile, ours is refused instead of undoing theirs.
  const activeId = (await revisions.getActive())?.revision_id ?? null;
  const warnings = [...input.warnings];

  const dialogues = new InMemoryDialogueRepository();
  for (const d of input.dialogues) await dialogues.create(d);
  const known = new Set(input.dialogues.map((d) => d.slug));
  const pg = new PgContentLookup();
  const content = {
    locations: pg.locations.bind(pg),
    characters: pg.characters.bind(pg),
    dialogues: async (slugs: readonly string[]) => new Set(slugs.filter((s) => known.has(s))),
  };

  const scenes = new PgSceneDefRepository();
  for (const scene of input.scenes) {
    const existing = await scenes.get(scene.slug);
    if (existing && existing.scene.id !== scene.id) {
      throw new Error(`scene '${scene.slug}' was already authored as a different scene (${existing.scene.id}); rename one of them`);
    }
    if (existing?.retiredAt) warnings.push(`${scene.slug}: scene is retired, not published`);
    else await scenes.upsertIfChanged(scene);
  }

  const [compiledDialogues, compiledScenes, compiledPools] = await Promise.all([
    compileDialogues({ dialogues, content }),
    compileScenes({ scenes, overlays: new PgSceneOverlayRepository(), content }),
    compilePools({ pools: new PgPersonalityPoolRepository(), links: new PgCharacterPoolRepository(), content }),
  ]);
  const errors = [...new Set([
    ...compiledDialogues.issues, ...compiledScenes.report.scenes.flatMap((e) => e.issues), ...compiledPools.issues,
  ].filter((i) => i.severity === 'error').map((i) => i.message))];
  if (errors.length > 0) {
    throw new Error(`nothing published, ${errors.length} error(s) (has the content migration run?):\n  ${errors.join('\n  ')}`);
  }

  const records = [...compiledScenes.records, ...compiledDialogues.records, ...compiledPools.records];
  const counts = { scenes: compiledScenes.records.length, dialogues: compiledDialogues.records.length, warnings };
  const active = activeId ? await revisions.getRevision(activeId) : undefined;
  if (active && active.manifest_hash === manifestHash(manifestFromRecords(records))) {
    return { status: 'unchanged', revisionId: active.revision_id, previous: active.revision_id, ...counts };
  }
  const published = await revisions.publish({ records, expectedActive: activeId, note });
  if (!published.ok) throw new Error(`nothing published: ${published.message}`);
  return { status: 'published', revisionId: published.revision.revision_id, previous: published.previous, ...counts };
}
