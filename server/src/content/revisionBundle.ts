// Moves a published revision between environments as one JSON file: content is authored and published on dev only,
// staging and production import the result. Images and the legacy content tables are not part of a revision.
import {
  characterPoolsArtifactFromBytes, dialogueArtifactFromBytes, extractDialogueCharacterRefs, manifestHash,
  personalityPoolArtifactFromBytes, sceneArtifactPayloadFromJSON, type RevisionId,
} from '@las-flores/api-contracts';
import { manifestFromRecords, sceneReferences, verifyArtifactRecord, type ArtifactRecord } from '@las-flores/api-planning';
import { PgArtifactStore, PgContentLookup, PgRevisionRepository } from '@las-flores/db';
import { queryOLTP } from '@las-flores/infra';

const FORMAT = 'las-flores-revision';
const VERSION = 1;

export interface RevisionBundle {
  format: typeof FORMAT;
  version: typeof VERSION;
  /** Id in the exporting database; the importing one assigns its own. */
  revision_id: RevisionId;
  note: string | null;
  manifest_hash: string;
  records: ArtifactRecord[];
}

export interface ImportRevisionResult {
  status: 'imported' | 'unchanged';
  revisionId: RevisionId;
  previous: RevisionId | null;
  artifacts: number;
}

/** The given revision, or the live one. */
export async function exportRevision(id?: RevisionId): Promise<RevisionBundle> {
  const revisions = new PgRevisionRepository();
  const revisionId = id ?? (await revisions.getActive())?.revision_id;
  if (!revisionId) throw new Error('nothing to export: no revision is active');
  const revision = await revisions.getRevision(revisionId);
  if (!revision) throw new Error(`revision '${revisionId}' does not exist`);
  const store = new PgArtifactStore();
  const records = await Promise.all(revision.manifest.entries.map(async (entry) => {
    const record = await store.get(entry.artifact_id);
    if (!record) throw new Error(`artifact '${entry.artifact_id}' does not exist`);
    // Identical bytes are stored once, under whichever name came first; the manifest has the name used here.
    return { ...record, artifact: { ...record.artifact, artifact_type: entry.artifact_type, name: entry.name } };
  }));
  return { format: FORMAT, version: VERSION, revision_id: revisionId, note: revision.note, manifest_hash: revision.manifest_hash, records };
}

/** Makes the bundle's revision live, or throws and changes nothing. */
export async function importRevision(raw: unknown): Promise<ImportRevisionResult> {
  const bundle = checkBundle(raw);
  const revisions = new PgRevisionRepository();
  // Read before checking: if someone publishes meanwhile, ours is refused instead of undoing theirs.
  const activeId = (await revisions.getActive())?.revision_id ?? null;
  const problems = await findProblems(bundle.records);
  if (problems.length > 0) {
    throw new Error(`nothing imported, ${problems.length} problem(s) (is this environment on the same release, with its content migrated?):\n  ${problems.join('\n  ')}`);
  }
  const artifacts = bundle.records.length;
  if (activeId && (await revisions.getRevision(activeId))?.manifest_hash === bundle.manifest_hash) {
    // publish() would catch a pointer that moved while checking; this path skips it.
    const now = (await revisions.getActive())?.revision_id ?? null;
    if (now !== activeId) throw new Error(`nothing imported: expected '${activeId}', but '${now}' is active`);
    return { status: 'unchanged', revisionId: activeId, previous: activeId, artifacts };
  }
  const note = `${bundle.note ?? 'revision'} (imported from ${bundle.revision_id})`;
  const published = await revisions.publish({ records: bundle.records, expectedActive: activeId, note });
  if (!published.ok) throw new Error(`nothing imported: ${published.message}`);
  return { status: 'imported', revisionId: published.revision.revision_id, previous: published.previous, artifacts };
}

function checkBundle(raw: unknown): RevisionBundle {
  const b = raw as Partial<RevisionBundle> | null;
  if (b?.format !== FORMAT || b.version !== VERSION || typeof b.manifest_hash !== 'string' || !Array.isArray(b.records) || b.records.length === 0) {
    throw new Error(`not a revision bundle (expected ${FORMAT} version ${VERSION} with at least one artifact)`);
  }
  b.records.forEach(verifyArtifactRecord);
  if (manifestHash(manifestFromRecords(b.records)) !== b.manifest_hash) throw new Error('the bundle is incomplete or was edited: its manifest hash does not match');
  return b as RevisionBundle;
}

/** What would only fail during play: artifacts this release cannot read, and content this database does not have. */
async function findProblems(records: readonly ArtifactRecord[]): Promise<string[]> {
  const problems: string[] = [];
  const locations = new Set<string>();
  const characters = new Set<string>();
  const vaultItems = new Set<string>();
  for (const { artifact, payload } of records) {
    try {
      switch (artifact.artifact_type) {
        case 'scene': {
          const { scene } = sceneArtifactPayloadFromJSON(JSON.parse(payload));
          locations.add(scene.base.location);
          for (const cast of sceneReferences(scene).casts) characters.add(cast.slug);
          break;
        }
        case 'dialogue': {
          const { dialogue } = dialogueArtifactFromBytes(payload);
          for (const ref of extractDialogueCharacterRefs(dialogue)) characters.add(ref.slug);
          for (const node of Object.values(dialogue.nodes)) {
            for (const { effects } of [node, ...(node.choices ?? [])]) if (effects?.vault_unlock) vaultItems.add(effects.vault_unlock.toLowerCase());
          }
          break;
        }
        case 'personality_pool': personalityPoolArtifactFromBytes(payload); break;
        case 'character_pools': characters.add(characterPoolsArtifactFromBytes(payload).character_slug); break;
        default: problems.push(`${artifact.artifact_type} '${artifact.name}': this release does not support it`);
      }
    } catch (err) {
      problems.push(`${artifact.artifact_type} '${artifact.name}': ${(err as Error).message}`);
    }
  }
  const content = new PgContentLookup();
  const [haveLocations, haveCharacters, vault] = await Promise.all([
    content.locations([...locations]),
    content.characters([...characters]),
    queryOLTP<{ id: string }>('SELECT id FROM vault_items WHERE id = ANY($1::uuid[])', [[...vaultItems]]),
  ]);
  const haveVaultItems = new Set(vault.rows.map((r) => r.id));
  const missing = (kind: string, wanted: Set<string>, have: { has(id: string): boolean }) =>
    [...wanted].filter((id) => !have.has(id)).sort().map((id) => `${kind} ${id} does not exist here`);
  return [
    ...problems,
    ...missing('location', locations, haveLocations),
    ...missing('character', characters, haveCharacters),
    ...missing('vault item', vaultItems, haveVaultItems),
  ];
}
