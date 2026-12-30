import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { oltpPool, queryOLTP } from '@las-flores/infra';
import { createSceneDef, dialogueDefFromJSON, stringifyDialogueArtifact } from '@las-flores/api-contracts';
import { buildArtifactRecord, buildSceneArtifactRecord, composeScene } from '@las-flores/api-planning';
import { PgArtifactReader, PgRevisionReader, PgRevisionRepository } from '@las-flores/db';
import { exportRevision, importRevision, type RevisionBundle } from '../../src/content/revisionBundle.js';
import { acquirePointerLock, deletePrefixedPublishRows } from '../helpers/pointerLock.js';

// Moving a revision between environments. One database plays both: export, delete the revision, import.
// Collision avoidance: slugs, artifact names and revision notes start with `revbundle`; rows use the dedicated
// `e9909020-…` UUIDs. It moves the global revision pointer, so it holds the pointer lock.
const PREFIX = 'revbundle';
const DISTRICT = 'e9909020-0000-4000-8000-0000000000d1';
const LOCATION = 'e9909020-0000-4000-8000-0000000000a1';
const CHARACTER = 'e9909020-0000-4000-8000-0000000000c1';
const VAULT_ITEM = 'e9909020-0000-4000-8000-0000000000f1';
const NOW = '2026-12-30T00:00:00.000Z';

function records(text: string) {
  const dialogue = dialogueDefFromJSON({
    schema_version: 1, slug: `${PREFIX}_talk`, title: 'Talk', start_node_id: 'a',
    nodes: { a: { id: 'a', type: 'character', speaker_id: `${PREFIX}_ana`, text, is_end: true, effects: { vault_unlock: VAULT_ITEM.toUpperCase() } } }, // Postgres returns ids in lowercase
  });
  const scene = createSceneDef({
    id: LOCATION, slug: `${PREFIX}_plaza`, title: 'Plaza', description: 'd', location: LOCATION, dialogue_refs: [dialogue.slug],
  });
  return [
    buildSceneArtifactRecord({ scene: composeScene(scene, []).scene, district_weather: 'clear' }, NOW),
    buildArtifactRecord('dialogue', dialogue.slug, stringifyDialogueArtifact({ dialogue, flags: [] }), NOW),
  ];
}

const activeId = async () => (await new PgRevisionReader().getActive())?.revision_id ?? null;

async function publishAndExport(text: string): Promise<RevisionBundle> {
  const out = await new PgRevisionRepository().publish({ records: records(text), expectedActive: await activeId(), note: PREFIX });
  if (!out.ok) throw new Error(out.message);
  // Through JSON, as the file does.
  return JSON.parse(JSON.stringify(await exportRevision()));
}

const deleteRevisions = () => deletePrefixedPublishRows(PREFIX);

const insertVaultItem = () => queryOLTP(
  `INSERT INTO vault_items (id, title, description, thumbnail_url) VALUES ($1, 'revbundle item', 'e2e', 'x') ON CONFLICT (id) DO NOTHING`, [VAULT_ITEM]);

async function cleanup(): Promise<void> {
  await deleteRevisions();
  await oltpPool.query('DELETE FROM vault_items WHERE id = $1', [VAULT_ITEM]);
  await oltpPool.query('DELETE FROM entity_aliases WHERE entity_id = ANY($1::uuid[])', [[LOCATION, CHARACTER]]);
  await oltpPool.query('DELETE FROM scenes WHERE id = $1', [LOCATION]);
  await oltpPool.query('DELETE FROM characters WHERE id = $1', [CHARACTER]);
  await oltpPool.query('DELETE FROM districts WHERE id = $1', [DISTRICT]);
}

describe('revision bundle (Postgres)', () => {
  let release: () => Promise<void>;

  beforeAll(async () => {
    release = await acquirePointerLock();
    await cleanup();
    await queryOLTP(`INSERT INTO districts (id, name, slug, description, x, y) VALUES ($1, 'revbundle district', 'revbundle-district', 'e2e', 0, 0)`, [DISTRICT]);
    await queryOLTP(`INSERT INTO scenes (id, name, description, district_id) VALUES ($1, 'revbundle plaza', 'e2e', $2)`, [LOCATION, DISTRICT]);
    await queryOLTP(`INSERT INTO characters (id, name, description, slug) VALUES ($1, 'revbundle ana', 'e2e', $2)`, [CHARACTER, `${PREFIX}_ana`]);
    await insertVaultItem();
  }, 30_000);
  afterEach(deleteRevisions);
  afterAll(async () => {
    try { await cleanup(); } finally { await release(); }
  });

  test('a revision arrives with the same content, and importing it again changes nothing', async () => {
    const bundle = await publishAndExport('hi');
    await deleteRevisions();
    expect(await activeId()).toBeNull();

    const first = await importRevision(bundle);
    expect(first).toMatchObject({ status: 'imported', previous: null, artifacts: 2 });
    const live = (await new PgRevisionReader().getRevision(first.revisionId))!;
    expect(live.manifest_hash).toBe(bundle.manifest_hash);
    for (const { artifact, payload } of bundle.records) {
      expect((await new PgArtifactReader().get(artifact.artifact_id))?.payload).toBe(payload);
    }

    expect(await importRevision(bundle)).toMatchObject({ status: 'unchanged', revisionId: first.revisionId });
  });

  test('replaces the live revision, and an older bundle can be exported by id', async () => {
    const old = await publishAndExport('old');
    const next = await publishAndExport('new');
    expect((await exportRevision(old.revision_id)).manifest_hash).toBe(old.manifest_hash);
    const live = await activeId();
    expect(await importRevision(old)).toMatchObject({ status: 'imported', previous: live });
    expect(next.manifest_hash).not.toBe(old.manifest_hash);
  });

  test('does not report unchanged content as live when another revision went live meanwhile', async () => {
    const bundle = await publishAndExport('old');
    const stale = (await new PgRevisionReader().getActive())!;
    await publishAndExport('new');
    const live = await activeId();
    // The first read happens before the other publish, every later one after it.
    jest.spyOn(PgRevisionRepository.prototype, 'getActive').mockResolvedValueOnce(stale);
    await expect(importRevision(bundle)).rejects.toThrow(/nothing imported.*is active/);
    expect(await activeId()).toBe(live);
  });

  test('refuses a revision this database cannot play, and leaves the live one alone', async () => {
    const bundle = await publishAndExport('old');
    await publishAndExport('live');
    const live = await activeId();
    await oltpPool.query('DELETE FROM vault_items WHERE id = $1', [VAULT_ITEM]);
    await queryOLTP(`UPDATE characters SET slug = 'revbundle_other' WHERE id = $1`, [CHARACTER]);
    await queryOLTP(`UPDATE scenes SET id = 'e9909020-0000-4000-8000-0000000000a2' WHERE id = $1`, [LOCATION]);
    try {
      const failure = await importRevision(bundle).then(() => '', (err: Error) => err.message);
      for (const missing of [`location ${LOCATION}`, `character ${PREFIX}_ana`, `vault item ${VAULT_ITEM}`]) expect(failure).toContain(missing);
      expect(await activeId()).toBe(live);
    } finally {
      await queryOLTP(`UPDATE scenes SET id = $1 WHERE id = 'e9909020-0000-4000-8000-0000000000a2'`, [LOCATION]);
      await queryOLTP('UPDATE characters SET slug = $2 WHERE id = $1', [CHARACTER, `${PREFIX}_ana`]);
      await insertVaultItem();
    }
  });

  test('refuses damaged bundles', async () => {
    const bundle = await publishAndExport('hi');
    await deleteRevisions();
    const [dialogue, scene] = bundle.records; // sorted by type
    const cases: Array<[unknown, RegExp]> = [
      [{ hello: 1 }, /not a revision bundle/],
      [{ ...bundle, version: 2 }, /not a revision bundle/],
      [{ ...bundle, records: [] }, /not a revision bundle/],
      [{ ...bundle, records: [scene] }, /incomplete or was edited/],
      [{ ...bundle, records: [scene, { ...dialogue, payload: dialogue.payload.replace('hi', 'ho') }] }, /integrity/],
      [{ ...bundle, manifest_hash: undefined }, /not a revision bundle/],
    ];
    for (const [raw, message] of cases) await expect(importRevision(raw)).rejects.toThrow(message);
    expect(await activeId()).toBeNull();
  });

  test('refuses content written for a newer server', async () => {
    const bundle = await publishAndExport('hi');
    const [dialogue, scene] = bundle.records; // sorted by type
    const newer = buildArtifactRecord('dialogue', dialogue.artifact.name, JSON.stringify({ ...JSON.parse(dialogue.payload), schema_version: 99 }), NOW);
    const out = await new PgRevisionRepository().publish({ records: [scene, newer], expectedActive: await activeId(), note: PREFIX });
    expect(out.ok).toBe(true);
    const newerBundle = await exportRevision();
    await deleteRevisions();
    await expect(importRevision(newerBundle)).rejects.toThrow(/dialogue 'revbundle_talk'.*schema_version/s);
    expect(await activeId()).toBeNull();
  });
});
