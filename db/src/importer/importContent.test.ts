import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hashPayload, loadContent } from './importContent';

const ID = 'd1640000-0000-4000-8000-0000000000';
let dir: string;
const put = async (rel: string, body: string) => { await mkdir(path.dirname(path.join(dir, rel)), { recursive: true }); await writeFile(path.join(dir, rel), body); };

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'import-content-'));
  await put('characters/ana_test/char_ana_test.yaml', `id: ${ID}01\nname: Ana Test\ndescription: x\nbirth_year: 2052\nbackground_and_role: [a, b]\n`);
  await put('scenes/cafe/scene_cafe.yaml', `id: ${ID}02\nname: Cafe\ndescription: x\ndistrict: Port Area\nweather: rain\n`);
  await put('districts/port/district_port.yaml', 'type: district\nslug: port\nname: Port\nweather: fog\n');
  await put('districts/port/locations/dock/location_dock.yaml', `id: ${ID}03\ntype: location\nname: Dock\n`);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('loadContent', () => {
  it('maps characters, scenes (as locations), districts and district locations', async () => {
    const c = await loadContent(dir);
    expect(c.errors).toEqual([]);
    expect(c.characters).toMatchObject([{ slug: 'ana_test', name: 'Ana Test', birthYear: 2052, background: ['a', 'b'] }]);
    expect(c.locations.map((l) => [l.slug, l.kind, l.districtSlug, l.weather])).toEqual([
      ['cafe', 'scene', 'port_area', 'rain'], ['dock', 'district_location', 'port', null]]);
    expect(c.districts).toMatchObject([{ slug: 'port', name: 'Port', weather: 'fog' }]);
  });

  it('reports every invalid file instead of stopping at the first (R1: nothing is imported)', async () => {
    await put('characters/bad_one/char_bad_one.yaml', 'name: no id\n');
    await put('scenes/stormy/scene_stormy.yaml', `id: ${ID}04\nname: S\ndescription: x\ndistrict: Port\nweather: not_a_weather\n`);
    const c = await loadContent(dir);
    expect(c.errors.some((e) => e.includes('bad_one'))).toBe(true);
    expect(c.errors.some((e) => e.includes('stormy') && e.includes('weather'))).toBe(true);
  });
});

describe('uniqueness and layouts', () => {
  it('lets a scene and a district location share a slug, but rejects duplicate character ids and the older <slug>.yaml scene layout is accepted', async () => {
    await put('districts/port/locations/cafe/location_cafe.yaml', `id: ${ID}05\ntype: location\nname: Cafe lore\n`);
    await put('scenes/old_layout/old_layout.yaml', `id: ${ID}06\nname: Old\ndescription: x\ndistrict: Port\n`);
    await mkdir(path.join(dir, 'scenes/empty_folder'), { recursive: true });
    let c = await loadContent(dir);
    expect(c.locations.filter((l) => l.slug === 'cafe').map((l) => l.kind).sort()).toEqual(['district_location', 'scene']);
    expect(c.locations.some((l) => l.slug === 'old_layout')).toBe(true);
    expect(c.errors.some((e) => e.includes('empty_folder') || e.includes('duplicate location'))).toBe(false);

    await put('characters/twin/char_twin.yaml', `id: ${ID}01\nname: Twin\ndescription: x\n`);
    c = await loadContent(dir);
    expect(c.errors).toContain(`duplicate character id "${ID}01"`);
  });
});

describe('hashPayload', () => {
  it('is key-order independent and content sensitive', () => {
    expect(hashPayload({ a: 1, b: { c: 2, d: 3 } })).toBe(hashPayload({ b: { d: 3, c: 2 }, a: 1 }));
    expect(hashPayload({ a: 1 })).not.toBe(hashPayload({ a: 2 }));
  });
});
