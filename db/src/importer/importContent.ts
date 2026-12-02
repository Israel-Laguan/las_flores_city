// SC-315: one-way content importer, content/ YAML -> planning.* (R2: no write-back; R1: validate everything
// before any DB mutation). Idempotent: rows are upserted by slug and only touched when the content hash changes.
// Scenes stay `planning.locations` (SC-S12); weather is a snapshot column (scene overrides district, SC-S5).
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import * as yaml from 'js-yaml';
import type { ZodType } from 'zod';
import { YAMLCharacterSchema, YAMLDistrictSchema, YAMLLocationSchema, YAMLSceneSchema } from '@las-flores/shared';
import { validateWeatherTag } from '@las-flores/api-contracts';
import { withOLTPTransaction } from '@las-flores/infra';

const SLUG_RE = /^[a-z0-9_-]+$/;

export interface CharacterRow { slug: string; contentId: string; name: string; physical: string | null; psychological: string | null; background: string[] | null; birthYear: number | null; payload: Record<string, unknown> }
export interface LocationRow { slug: string; kind: 'scene' | 'district_location'; contentId: string; name: string; districtSlug: string | null; weather: string | null; payload: Record<string, unknown> }
export interface DistrictRow { slug: string; name: string | null; weather: string | null; payload: Record<string, unknown> }
export interface LoadedContent { characters: CharacterRow[]; locations: LocationRow[]; districts: DistrictRow[]; errors: string[] }
export type ImportResult = { characters: number; locations: number; districts: number; changed: number; dryRun: boolean };

/** Subfolders of `dir`. A required directory that cannot be read throws (a wrong contentDir must never look like
 *  "no content" — the retire pass would then retire every row); an optional one may be absent (ENOENT only). */
const subdirs = async (dir: string, optional = false): Promise<string[]> => {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch (e) {
    if (optional && (e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
};

const slugify = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/** Reads + validates every entity file; never touches the database. */
export async function loadContent(contentDir: string): Promise<LoadedContent> {
  const out: LoadedContent = { characters: [], locations: [], districts: [], errors: [] };
  const fail = (file: string, msg: string) => out.errors.push(`${path.relative(contentDir, file)}: ${msg}`);

  async function read<T>(dir: string, file: string, schema: ZodType<T>): Promise<{ raw: Record<string, any>; data: T } | null> {
    const full = path.join(dir, file);
    try {
      const raw = yaml.load(await readFile(full, 'utf8')) as Record<string, any>;
      const parsed = schema.safeParse(raw);
      if (!parsed.success) { fail(full, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')); return null; }
      return { raw, data: parsed.data };
    } catch (e) { fail(full, (e as Error).message); return null; }
  }
  const find = async (dir: string, prefix: string) => (await readdir(dir)).find((f) => f.startsWith(prefix) && f.endsWith('.yaml'));
  const weatherOf = (file: string, v: unknown): string | null => {
    try { return validateWeatherTag(v); } catch (e) { fail(file, `weather: ${(e as Error).message}`); return null; }
  };
  const checkSlug = (dir: string, slug: string) => { if (!SLUG_RE.test(slug)) fail(dir, `slug "${slug}" must match ${SLUG_RE}`); };

  for (const slug of await subdirs(path.join(contentDir, 'characters'))) {
    const dir = path.join(contentDir, 'characters', slug);
    checkSlug(dir, slug);
    const file = await find(dir, 'char_');
    if (!file) { fail(dir, 'missing char_*.yaml'); continue; }
    const r = await read(dir, file, YAMLCharacterSchema);
    if (!r) continue;
    const d = r.data;
    out.characters.push({ slug, contentId: d.id, name: d.name, physical: d.physical_description ?? null, psychological: d.psychological_description ?? null, background: d.background_and_role ?? null, birthYear: d.birth_year ?? null, payload: r.raw });
  }

  for (const slug of await subdirs(path.join(contentDir, 'scenes'))) {
    const dir = path.join(contentDir, 'scenes', slug);
    checkSlug(dir, slug);
    if (!(await readdir(dir)).length) continue; // empty folder (git does not track it): nothing to import
    // Both layouts exist in content/: scene_<slug>.yaml and the older <slug>.yaml.
    const file = (await find(dir, 'scene_')) ?? ((await readdir(dir)).includes(`${slug}.yaml`) ? `${slug}.yaml` : undefined);
    if (!file) { fail(dir, 'missing scene_*.yaml or <slug>.yaml'); continue; }
    const r = await read(dir, file, YAMLSceneSchema);
    if (!r) continue;
    out.locations.push({ slug, kind: 'scene', contentId: r.data.id, name: r.data.name, districtSlug: slugify(r.data.district) || null, weather: weatherOf(path.join(dir, file), r.raw.weather ?? r.raw.metadata?.weather), payload: r.raw });
  }

  for (const district of await subdirs(path.join(contentDir, 'districts'))) {
    const ddir = path.join(contentDir, 'districts', district);
    checkSlug(ddir, district);
    const dfile = (await readdir(ddir)).find((f) => f.startsWith('district_') && f.endsWith('.yaml'));
    const dr = dfile ? await read(ddir, dfile, YAMLDistrictSchema) : null;
    if (dfile && dr && dr.data.slug !== district) fail(path.join(ddir, dfile), `slug "${dr.data.slug}" does not match folder "${district}"`);
    out.districts.push({ slug: district, name: dr?.data.name ?? null, weather: dfile ? weatherOf(path.join(ddir, dfile), dr?.raw.weather) : null, payload: dr?.raw ?? { type: 'district', slug: district } });

    for (const slug of await subdirs(path.join(ddir, 'locations'), true)) {
      const dir = path.join(ddir, 'locations', slug);
      checkSlug(dir, slug);
      const file = await find(dir, 'location_');
      if (!file) { fail(dir, 'missing location_*.yaml'); continue; }
      const r = await read(dir, file, YAMLLocationSchema);
      if (r) out.locations.push({ slug, kind: 'district_location', contentId: r.data.id, name: r.data.name, districtSlug: district, weather: null, payload: r.raw });
    }
  }

  // Scenes and district locations legitimately share slugs (e.g. far_south), so locations are unique per kind.
  const dup = (label: string, keys: string[]) => {
    const seen = new Set<string>();
    for (const k of keys) { if (seen.has(k)) out.errors.push(`duplicate ${label} "${k}"`); seen.add(k); }
  };
  dup('character slug', out.characters.map((r) => r.slug));
  dup('character id', out.characters.map((r) => r.contentId));
  dup('location slug', out.locations.map((r) => `${r.kind}:${r.slug}`));
  dup('location id', out.locations.map((r) => r.contentId));
  return out;
}

const canonical = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canonical)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as object).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canonical(x)]))
  : v;
export const hashPayload = (payload: unknown): string => createHash('sha256').update(JSON.stringify(canonical(payload))).digest('hex');

export async function importContent(
  contentDir: string,
  // `withTransaction` lets tests target a scratch database; production uses the infra oltpPool.
  opts: { dryRun?: boolean; withTransaction?: typeof withOLTPTransaction } = {},
): Promise<ImportResult> {
  const c = await loadContent(contentDir);
  if (c.errors.length) throw new Error(`content validation failed (nothing imported):\n${c.errors.join('\n')}`);
  const result: ImportResult = { characters: c.characters.length, locations: c.locations.length, districts: c.districts.length, changed: 0, dryRun: !!opts.dryRun };
  if (opts.dryRun) return result;

  await (opts.withTransaction ?? withOLTPTransaction)(async (client) => {
    const upsert = async (sql: string, params: unknown[]) => { result.changed += (await client.query(sql, params)).rowCount ?? 0; };
    for (const d of c.districts) {
      await upsert(`INSERT INTO planning.districts (slug, name, weather, payload, content_hash) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, weather = EXCLUDED.weather, payload = EXCLUDED.payload,
          content_hash = EXCLUDED.content_hash, retired_at = NULL WHERE planning.districts.content_hash <> EXCLUDED.content_hash OR planning.districts.retired_at IS NOT NULL`,
        [d.slug, d.name, d.weather, d.payload, hashPayload(d.payload)]);
    }
    for (const l of c.locations) {
      await upsert(`INSERT INTO planning.locations (slug, kind, content_id, name, district_slug, weather, payload, content_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (kind, slug) DO UPDATE SET content_id = EXCLUDED.content_id, name = EXCLUDED.name, district_slug = EXCLUDED.district_slug,
          weather = EXCLUDED.weather, payload = EXCLUDED.payload, content_hash = EXCLUDED.content_hash, retired_at = NULL
        WHERE planning.locations.content_hash <> EXCLUDED.content_hash OR planning.locations.retired_at IS NOT NULL`,
        [l.slug, l.kind, l.contentId, l.name, l.districtSlug, l.weather, l.payload,
          // district_slug comes from the folder, not the payload: hash it too or a moved file would never update.
          hashPayload({ payload: l.payload, districtSlug: l.districtSlug, weather: l.weather })]);
    }
    for (const ch of c.characters) {
      await upsert(`INSERT INTO planning.characters (slug, content_id, name, physical_description, psychological_description, background_and_role, birth_year, payload, content_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT (slug) DO UPDATE SET content_id = EXCLUDED.content_id, name = EXCLUDED.name, physical_description = EXCLUDED.physical_description,
          psychological_description = EXCLUDED.psychological_description, background_and_role = EXCLUDED.background_and_role, birth_year = EXCLUDED.birth_year,
          payload = EXCLUDED.payload, content_hash = EXCLUDED.content_hash, retired_at = NULL
        WHERE planning.characters.content_hash <> EXCLUDED.content_hash OR planning.characters.retired_at IS NOT NULL`,
        [ch.slug, ch.contentId, ch.name, ch.physical, ch.psychological, ch.background, ch.birthYear, ch.payload, hashPayload(ch.payload)]);
    }
    // Rows whose source file disappeared are retired, never deleted (same rule as the other planning tables).
    const retire = async (table: string, kindFilter: string, slugs: string[]) => {
      result.changed += (await client.query(
        `UPDATE planning.${table} SET retired_at = NOW() WHERE retired_at IS NULL ${kindFilter} AND slug <> ALL($1::text[])`, [slugs])).rowCount ?? 0;
    };
    await retire('districts', '', c.districts.map((r) => r.slug));
    await retire('characters', '', c.characters.map((r) => r.slug));
    for (const kind of ['scene', 'district_location'] as const) {
      await retire('locations', `AND kind = '${kind}'`, c.locations.filter((l) => l.kind === kind).map((l) => l.slug));
    }
  });
  return result;
}
