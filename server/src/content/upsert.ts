import * as yaml from 'js-yaml';
import fs from 'fs/promises';
import path from 'path';
import { YAMLDistrictSchema, VaultFileSchema, VaultItemSchema, YAMLMissionSchema, ShopItemFileSchema, ShopItemSchema, type ContentType } from '@las-flores/shared';
import { queryOLTP } from '@las-flores/infra';
import { setCache, deleteCache } from '@las-flores/infra';
import { sanitizeText } from './validate-xss.js';
import type { AppliedMigration } from './migrate.js';
import {
  upsertCharacter,
  upsertDialogueTree,
  upsertDialogueOverlay,
  upsertScene,
  upsertGig,
  upsertMystery,
  upsertVaultItem,
  upsertShopItem,
  upsertMapTile,
  upsertStoryBeat,
} from './content-upserts.js';
import { extractContentIds, getContentTypeFromPath } from './path-utils.js';
import { canonType, findChangedSinceBaseline, recordBaselineRevisions } from '../services/RevisionService.js';

const CONTENT_TYPE_TABLE: Record<ContentType, string> = {
  character: 'characters',
  dialogue: 'dialogue_trees',
  overlay: 'dialogue_overlays',
  scene: 'scenes',
  location: 'scenes',
  district: 'districts',
  gig: 'gigs',
  mission: 'mysteries',
  story: 'story_beats',
  vault: 'vault_items',
  shop_item: 'shop_items',
  map_tile: 'map_tiles',
  story_beat: 'story_beats',
};

/** The subset of `ids` that already has a row. */
async function findExistingIds(contentType: ContentType, ids: string[]): Promise<string[]> {
  // story beats and districts (migrations 034/035) are keyed by slug, not UUID
  const [key, type] = ['story_beat', 'story', 'district'].includes(contentType) ? ['slug', 'text'] : ['id', 'uuid'];
  const result = await queryOLTP<{ key: string }>(
    `SELECT ${key} AS key FROM ${CONTENT_TYPE_TABLE[contentType]} WHERE ${key} = ANY($1::${type}[])`,
    [ids]
  );
  return result.rows.map((row) => row.key);
}

/** Map tile files carry no ids; tiles are matched by district and position. */
async function findExistingTileIds(data: any): Promise<string[]> {
  const tiles: Array<{ x: number; y: number }> = data.tiles ?? [];
  const result = await queryOLTP<{ id: string }>(
    `SELECT t.id FROM map_tiles t JOIN districts d ON d.id = t.district_id
      WHERE d.name = $1 AND (t.x, t.y) IN (SELECT * FROM unnest($2::int[], $3::int[]))`,
    [data.district, tiles.map((t) => t.x), tiles.map((t) => t.y)]
  );
  return result.rows.map((row) => row.id);
}

/** The ids of the file's entities that already have a row. */
export async function findExistingContent(contentType: ContentType, data: any): Promise<string[]> {
  return contentType === 'map_tile'
    ? findExistingTileIds(data)
    : findExistingIds(contentType, extractContentIds(contentType, data));
}

async function processCharacterData(data: any, filePath: string): Promise<string> {
  // Derive slug from the character's folder name:
  //   content/characters/carlos_mendoza/char_carlos_mendoza.yaml → "carlos_mendoza"
  const slug = path.basename(path.dirname(filePath));
  if (!/^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(slug)) {
    throw new Error(`Cannot derive a valid character slug from path: ${filePath}`);
  }
  return upsertCharacter(data, slug);
}

async function processDialogueData(data: any): Promise<string> {
  return upsertDialogueTree(data);
}

async function processOverlayData(data: any): Promise<string> {
  return upsertDialogueOverlay(data);
}

async function processSceneData(data: any): Promise<string> {
  if (!data) throw new Error("Invalid scene data: content is empty");
  const contentId = await upsertScene(data);
  const npcIds: string[] = data.metadata?.npcs || [];
  const uniqueNpcIds = [...new Set(npcIds)];
  for (const charId of uniqueNpcIds) {
    await queryOLTP(
      "INSERT INTO scene_characters (scene_id, character_id, is_permanent, default_mood) VALUES ($1, $2, true, 'neutral') ON CONFLICT (scene_id, character_id) DO NOTHING",
      [contentId, charId]
    );
  }
  return contentId;
}

async function processGigData(data: any): Promise<string> {
  if (!data) throw new Error("Invalid gig data: content is empty");
  const gigs = data.gigs || [data];
  const ids: string[] = [];
  for (const gig of gigs) {
    const id = await upsertGig(gig);
    ids.push(id);
  }
  return ids.join(',');
}

async function processVaultData(data: any): Promise<string> {
  (data.vault_items ? VaultFileSchema : VaultItemSchema).parse(data);
  const vaultItems = data.vault_items || [data];
  const vaultIds: string[] = [];
  for (const item of vaultItems) {
    const id = await upsertVaultItem(item);
    vaultIds.push(id);
  }
  return vaultIds.join(',');
}

async function processMissionData(data: any): Promise<string> {
  if (!data) throw new Error("Invalid mission data: content is empty");
  const missions = data.missions || [data];
  const missionIds: string[] = [];
  for (const mission of missions) {
    YAMLMissionSchema.parse(mission);
    const id = await upsertMystery(mission);
    missionIds.push(id);
  }
  return missionIds.join(',');
}

async function processStoryData(data: any): Promise<string> {
  if (!data) throw new Error("Invalid story data: content is empty");

  // Beats-based story format: { id, name, description, beats: [...] }
  if (data.beats) {
    const slugs: string[] = [];
    for (const beat of data.beats) {
      await upsertStoryBeat(beat);
      slugs.push(beat.slug);
    }
    return slugs.join(',');
  }

  throw new Error('Story data must have a beats array');
}

async function processShopItemData(data: any): Promise<string> {
  (data.shop_items ? ShopItemFileSchema : ShopItemSchema).parse(data);
  const shopItems = data.shop_items || [data];
  const shopIds: string[] = [];
  for (const item of shopItems) {
    const id = await upsertShopItem(item);
    shopIds.push(id);
  }
  return shopIds.join(',');
}

async function processLocationData(data: any): Promise<string> {
  if (!data?.name) throw new Error("Invalid location data: name is required");
  if (!data?.id) throw new Error("Invalid location data: id is required");
  const sceneData = {
    ...data,
    id: data.id,
    name: data.name,
    description: sanitizeText(data.description || data.history || ''),
    district: data.district || 'Unknown',
    image_url: data.image_url || data.asset_paths?.image || null,
    background_url: data.background_url || data.asset_paths?.background || null,
    ambient_sound_url: null,
    mood: 'neutral',
    available_dialogues: [],
    metadata: { ...data, type: 'location' },
  };
  // image_urls and background_urls (JSONB arrays for cascade) are carried
  // from the source YAML via the spread above; no extra mapping needed.
  return upsertScene(sceneData);
}

async function processDistrictData(data: any): Promise<string> {
  const { validateWeatherTag } = await import('@las-flores/api-contracts');
  const parsed = YAMLDistrictSchema.parse(data);
  const weather = validateWeatherTag(parsed.weather);
  // Districts are created by migrations; this only updates authorable fields.
  // A missing `weather:` leaves the existing value (column default 'clear').
  const result = await queryOLTP(
    `UPDATE districts SET weather = COALESCE($2, weather), name = COALESCE($3, name) WHERE slug = $1`,
    [parsed.slug, weather, parsed.name ?? null]
  );
  if (result.rowCount === 0) {
    throw new Error(`District "${parsed.slug}" not found. Districts are created by migrations, not content.`);
  }
  return parsed.slug;
}

async function processMapTileData(data: any): Promise<string> {
  const { MapTileFileSchema } = await import('@las-flores/shared');
  MapTileFileSchema.parse(data);

  const districtName = data.district || 'Unknown';

  // Look up canonical district — do NOT auto-create
  const districtResult = await queryOLTP(
    `SELECT id FROM districts WHERE name = $1`,
    [districtName]
  );
  if (districtResult.rows.length === 0) {
    throw new Error(`District "${districtName}" not found. Create the district record before importing tiles.`);
  }
  const districtId = districtResult.rows[0].id;

  const tileIds: string[] = [];
  for (const tile of data.tiles) {
    const id = await upsertMapTile({
      district_id: districtId,
      x: tile.x,
      y: tile.y,
      terrain_type: tile.terrain_type,
      base_image_url: tile.base_image_url,
      overlay_image_url: tile.overlay_image_url,
      rotation: tile.rotation,
      is_flipped: tile.is_flipped,
      metadata: tile.metadata,
    });
    tileIds.push(id);
  }
  return tileIds.join(',');
}

export async function processStoryBeatData(data: any): Promise<string> {
  const slugs: string[] = [];

  if (data.beats) {
    // Registry format: { beats: [{ slug, label, order, description }, ...] }
    const { StoryBeatRegistrySchema } = await import('@las-flores/shared');
    const parsed = StoryBeatRegistrySchema.parse(data);
    for (const beat of parsed.beats) {
      await upsertStoryBeat(beat);
      slugs.push(beat.slug);
    }
  } else if (data.id) {
    // Individual beat file: { id, name, description, metadata }
    const normalizedBeat = {
      slug: data.id,
      label: data.name || data.id,
      order: data.metadata?.order ?? 0,
      description: data.description || '',
    };
    await upsertStoryBeat(normalizedBeat);
    slugs.push(normalizedBeat.slug);
  } else {
    return '';
  }

  // Refresh cache from the complete story_beats table so it contains all
  // registered slugs, not just the ones from the current file/batch.
  const { rows } = await queryOLTP<{ slug: string }>('SELECT slug FROM story_beats');
  const allSlugs = rows.map(r => r.slug);
  await deleteCache('story_beats:slugs');
  // TTL 0 = no expiry — invalidated explicitly by deleteCache before each re-population
  await setCache('story_beats:slugs', allSlugs, 0);
  return slugs.join(',');
}

export interface CanonTracker {
  /** `type:id` of every entity the run has seen. */
  recorded: Set<string>;
  /** Receives the rows a file had already written when it failed. */
  applied: AppliedMigration[];
}

/**
 * Pass a `tracker`, one per run, to store each existing row as a canon revision before its first
 * change. A later file touching the same row must not store the run's own output as its prior state.
 */
export async function processContentFile(filePath: string, tracker?: CanonTracker): Promise<AppliedMigration> {
  const contentType = getContentTypeFromPath(filePath);
  if (!contentType) throw new Error(`Could not determine content type from path: ${filePath}`);

  const content = await fs.readFile(filePath, 'utf-8');
  const data = yaml.load(content) as any;
  if (!data) throw new Error(`Invalid ${contentType} data: content is empty`);

  const canonKey = (id: string) => `${canonType(contentType)}:${id}`;
  const existingIds = await findExistingContent(contentType, data);
  if (tracker) {
    const { recorded } = tracker;
    await recordBaselineRevisions(contentType, existingIds.filter((id) => !recorded.has(canonKey(id))));
    for (const id of existingIds) recorded.add(canonKey(id));
  }

  const describe = (ids: string[]): AppliedMigration => {
    const createdIds = ids.filter((id) => !existingIds.includes(id));
    return {
      filePath: path.relative(process.cwd(), filePath),
      contentType,
      contentId: ids.join(','),
      action: ids.length > 0 && createdIds.length === ids.length ? 'created' : 'updated',
      createdIds,
    };
  };

  let contentId: string;
  try {
    contentId = await writeContent(contentType, data, filePath);
  } catch (error) {
    // The upserts are not one transaction: report what was written, or a rollback would miss it.
    if (tracker) {
      try {
        const changed = await findChangedSinceBaseline(contentType, await findExistingContent(contentType, data));
        if (changed.length > 0) tracker.applied.push(describe(changed));
      } catch (err: any) {
        console.warn(`[revision] Could not find what ${filePath} wrote before failing:`, err?.message);
      }
    }
    throw error;
  }

  const ids = contentId.split(',').filter(Boolean);
  for (const id of ids) tracker?.recorded.add(canonKey(id));
  return describe(ids);
}

async function writeContent(contentType: ContentType, data: any, filePath: string): Promise<string> {
  switch (contentType) {
    case 'character': return processCharacterData(data, filePath);
    case 'dialogue': return processDialogueData(data);
    case 'overlay': return processOverlayData(data);
    case 'scene': return processSceneData(data);
    case 'gig': return processGigData(data);
    case 'vault': return processVaultData(data);
    case 'mission': return processMissionData(data);
    case 'story': return processStoryData(data);
    case 'shop_item': return processShopItemData(data);
    case 'location': return processLocationData(data);
    case 'district': return processDistrictData(data);
    case 'map_tile': return processMapTileData(data);
    case 'story_beat': return processStoryBeatData(data);
    default: throw new Error(`Unsupported content type: ${contentType}`);
  }
}
