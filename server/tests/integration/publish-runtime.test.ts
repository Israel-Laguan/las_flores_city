import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { oltpPool, queryOLTP } from '@las-flores/infra';
import { createSceneDef, dialogueDefFromJSON } from '@las-flores/api-contracts';
import { PgRevisionReader, PgRevisionRepository, PgSceneDefRepository, PgSceneOverlayRepository } from '@las-flores/db';
import { publishRuntime } from '../../src/content/publishRuntime.js';
import type { RuntimeContent } from '../../src/content/runtimeContent.js';
import { acquirePointerLock, deletePrefixedPublishRows } from '../helpers/pointerLock.js';

// SC-901: content -> one published revision, on Postgres.
// Collision avoidance: slugs, artifact names and revision notes start with `sc901pub`; fixture rows use the dedicated
// `e9909010-…` UUIDs. It compiles EVERY active scene and moves the global pointer, so it holds the pointer lock and
// runs in the serial schema phase (jest.config.js), where no other suite's half-made scenes can be picked up.
const PREFIX = 'sc901pub';
const DISTRICT = 'e9909010-0000-4000-8000-0000000000d1';
const LOCATION = 'e9909010-0000-4000-8000-0000000000a1';
const CHARACTER = 'e9909010-0000-4000-8000-0000000000c1';

const dialogue = (slug: string, text: string, speaker?: string) => dialogueDefFromJSON({
  schema_version: 1, slug, title: 'Talk', start_node_id: 'a',
  nodes: { a: { id: 'a', type: 'character', ...(speaker ? { speaker_id: speaker } : {}), text, is_end: true } },
});
/** Dialogues that scenes already in this DB refer to (a dev DB with published content): stubbed so those compile. */
let others: string[] = [];
/** Artifacts stored before the suite. Its stubs reuse real dialogue names, so they cannot be found by prefix. */
let artifactsBefore: string[] | undefined;

const content = (text: string, speaker = `${PREFIX}_ana`): RuntimeContent => ({
  dialogues: [dialogue(`${PREFIX}_talk`, text, speaker), ...others.map((slug) => dialogue(slug, 'stub'))],
  scenes: [createSceneDef({ id: LOCATION, slug: `${PREFIX}_plaza`, title: 'Plaza', description: 'd', location: LOCATION, dialogue_refs: [`${PREFIX}_talk`] })],
  characterSlugs: new Set([speaker]),
  warnings: [],
});

async function cleanup(): Promise<void> {
  const { rows: ours } = await oltpPool.query<{ artifact_id: string }>(
    `SELECT DISTINCT e.artifact_id FROM publish.revision_entries e JOIN publish.revisions r USING (revision_id) WHERE r.note LIKE $1`,
    [`${PREFIX}%`],
  );
  await deletePrefixedPublishRows(PREFIX);
  if (artifactsBefore) {
    await oltpPool.query('DELETE FROM publish.artifacts WHERE artifact_id = ANY($1) AND artifact_id <> ALL($2)', [ours.map((r) => r.artifact_id), artifactsBefore]);
  }
  await oltpPool.query('DELETE FROM planning.scene_defs WHERE slug LIKE $1', [`${PREFIX}\\_%`]);
  await oltpPool.query('DELETE FROM entity_aliases WHERE entity_id = ANY($1::uuid[])', [[LOCATION, CHARACTER]]);
  await oltpPool.query('DELETE FROM scenes WHERE id = $1', [LOCATION]);
  await oltpPool.query('DELETE FROM characters WHERE id = $1', [CHARACTER]);
  await oltpPool.query('DELETE FROM districts WHERE id = $1', [DISTRICT]);
}

describe('publishRuntime (Postgres)', () => {
  let release: () => Promise<void>;
  const activeId = async () => (await new PgRevisionRepository().getActive())?.revision_id;

  beforeAll(async () => {
    release = await acquirePointerLock();
    await cleanup();
    artifactsBefore = (await queryOLTP<{ artifact_id: string }>('SELECT artifact_id FROM publish.artifacts')).rows.map((r) => r.artifact_id);
    const scenes = await new PgSceneDefRepository().list();
    const overlays = (await Promise.all(scenes.map((s) => new PgSceneOverlayRepository().listByBase(s.slug)))).flat();
    others = [...new Set([
      ...scenes.flatMap((r) => r.scene.dialogue_refs),
      ...overlays.flatMap((r) => r.overlay.ops.flatMap((op) => (op.op === 'add_dialogue_refs' ? op.refs : []))),
    ])];
    await queryOLTP(`INSERT INTO districts (id, name, slug, description, x, y) VALUES ($1, 'sc901pub district', 'sc901pub-district', 'e2e', 0, 0)`, [DISTRICT]);
    await queryOLTP(`INSERT INTO scenes (id, name, description, district_id) VALUES ($1, 'sc901pub plaza', 'e2e', $2)`, [LOCATION, DISTRICT]);
    await queryOLTP(`INSERT INTO characters (id, name, description, slug) VALUES ($1, 'sc901pub ana', 'e2e', $2)`, [CHARACTER, `${PREFIX}_ana`]);
  }, 30_000);
  afterAll(async () => {
    try { await cleanup(); } finally { await release(); }
  });

  test('publishes, skips unchanged content, publishes a change, and leaves the live revision alone on errors', async () => {
    const first = await publishRuntime(content('hi'), PREFIX);
    expect([first.status, first.previous]).toEqual(['published', null]);
    const manifest = (await new PgRevisionReader().getRevision(first.revisionId))!.manifest.entries.map((e) => `${e.artifact_type}:${e.name}`);
    expect(manifest).toEqual(expect.arrayContaining([`scene:${PREFIX}_plaza`, `dialogue:${PREFIX}_talk`]));

    expect(await publishRuntime(content('hi'), PREFIX)).toMatchObject({ status: 'unchanged', revisionId: first.revisionId });

    const second = await publishRuntime(content('hello'), PREFIX);
    expect(second).toMatchObject({ status: 'published', previous: first.revisionId });

    const broken = content('hey', `${PREFIX}_nobody`);
    broken.scenes[0] = { ...broken.scenes[0], title: 'Never published' };
    await expect(publishRuntime(broken, PREFIX)).rejects.toThrow(/sc901pub_nobody/);
    expect(await activeId()).toBe(second.revisionId);
    expect((await new PgSceneDefRepository().get(`${PREFIX}_plaza`))!.scene.title).toBe('Plaza');
  });

  test('concurrent publishes run one after the other, each with its own scenes', async () => {
    const titled = (title: string) => {
      const c = content(title);
      c.scenes[0] = { ...c.scenes[0], title };
      return c;
    };
    const results = await Promise.all(['A', 'B', 'C'].map((t) => publishRuntime(titled(t), PREFIX)));
    const reader = new PgRevisionReader();
    const seen = await Promise.all(results.map(async (r) => {
      const { entries } = (await reader.getRevision(r.revisionId))!.manifest;
      const ids = [`${PREFIX}_plaza`, `${PREFIX}_talk`].map((name) => entries.find((e) => e.name === name)!.artifact_id);
      const { rows } = await queryOLTP<{ payload: string }>('SELECT payload FROM publish.artifacts WHERE artifact_id = ANY($1) ORDER BY artifact_type DESC', [ids]);
      return rows.map((row) => row.payload);
    }));
    ['A', 'B', 'C'].forEach((t, i) => {
      expect(seen[i][0]).toContain(`"title":"${t}"`);
      expect(seen[i][1]).toContain(`"text":"${t}"`);
    });
  });

  test('refuses to overwrite a different scene that was authored under the same slug', async () => {
    await new PgSceneDefRepository().upsertIfChanged({ ...content('x').scenes[0], id: 'e9909010-0000-4000-8000-0000000000b9' });
    await expect(publishRuntime(content('x'), PREFIX)).rejects.toThrow(/already authored/);
  });
});
