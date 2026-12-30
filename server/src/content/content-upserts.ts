import { queryOLTP, withOLTPTransaction } from '@las-flores/infra';
import { renameToSlug } from '../database/repositories/RelationshipRepository.js';
import { sanitizeText } from './validate-xss.js';
import { normalizeUuid } from './uuid-utils.js';
import { publishDialogueTree } from '../services/ContentPublishService.js';

export async function upsertCharacter(data: any, slug?: string): Promise<string> {
  try {
    return await withOLTPTransaction(async (client) => {
      const before = await client.query('SELECT slug FROM characters WHERE id = $1 FOR UPDATE', [data.id]);
      const result = await client.query(
        `INSERT INTO characters (id, name, title, description, physical_description, psychological_description, background_and_role, birth_year, avatar_url, portrait_urls, atlas_url, available_dialogues, metadata, slug)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
          ON CONFLICT (id) DO UPDATE SET
            name = EXCLUDED.name,
            title = EXCLUDED.title,
            description = EXCLUDED.description,
            physical_description = EXCLUDED.physical_description,
            psychological_description = EXCLUDED.psychological_description,
            background_and_role = EXCLUDED.background_and_role,
            birth_year = EXCLUDED.birth_year,
            avatar_url = EXCLUDED.avatar_url,
            portrait_urls = EXCLUDED.portrait_urls,
            atlas_url = EXCLUDED.atlas_url,
            available_dialogues = EXCLUDED.available_dialogues,
            metadata = EXCLUDED.metadata,
            slug = COALESCE(EXCLUDED.slug, characters.slug),
            updated_at = NOW()
          RETURNING id`,
        [
          data.id,
          data.name,
          data.title || null,
          sanitizeText(data.description),
          data.physical_description ? sanitizeText(data.physical_description) : null,
          data.psychological_description ? sanitizeText(data.psychological_description) : null,
          data.background_and_role?.length > 0 ? data.background_and_role : null,
          data.birth_year ?? null,
          data.avatar_url || null,
          JSON.stringify(data.portrait_urls || []),
          data.atlas_url || null,
          data.available_dialogues?.length > 0 ? `{${data.available_dialogues.join(',')}}` : '{}',
          JSON.stringify(data.metadata || {}),
          slug || null
        ]
      );
      if (slug && before.rows[0]?.slug === null) await renameToSlug(client, result.rows[0].id, slug);
      return result.rows[0].id;
    });
  } catch (error: any) {
    if (error?.code === '23505') {
      throw new Error(`Duplicate character slug "${slug}"`);
    }
    throw error;
  }
}

export async function upsertDialogueTree(data: any): Promise<string> {
    // M23 externalization: publish the tree's node map to MinIO/CDN and store
  // the resulting `content_url`. The in-DB `nodes` JSONB column is dropped in
  // M32, so this pointer is now the sole source of the node map at runtime.
  let contentUrl: string | null = null;
  try {
    contentUrl = await publishDialogueTree(data.id, JSON.stringify({ nodes: data.nodes || {} }));
  } catch (error: any) {
    // Re-throw: after M32 drops the JSONB fallback, a NULL content_url means
    // the tree is unloadable at runtime. A caught-and-continued failure would
    // commit a dead pointer, causing runtime resolution failures and causing
    // later migrations to skip the row (ON CONFLICT DO UPDATE keeps the stale null).
    throw new Error(
      `[content-upserts] Failed to publish dialogue tree ${data.id} to CDN: ${error?.message}`
    );
  }

  const result = await queryOLTP(
    `INSERT INTO dialogue_trees (id, name, description, start_node_id, content_url, metadata,
                                character_id, scene_id, mission_id, dialogue_scope)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        description = EXCLUDED.description,
        start_node_id = EXCLUDED.start_node_id,
        content_url = EXCLUDED.content_url,
        metadata = EXCLUDED.metadata,
        character_id = EXCLUDED.character_id,
        scene_id = EXCLUDED.scene_id,
        mission_id = EXCLUDED.mission_id,
        dialogue_scope = EXCLUDED.dialogue_scope,
        updated_at = NOW()
      RETURNING id`,
    [data.id, data.name, data.description || null, data.start_node_id, contentUrl, JSON.stringify(data.metadata || {}),
     normalizeUuid(data.character_id), normalizeUuid(data.scene_id), normalizeUuid(data.mission_id), data.dialogue_scope || 'character']
  );
  return result.rows[0].id;
}

export async function upsertDialogueOverlay(data: any): Promise<string> {
  const result = await queryOLTP(
    `INSERT INTO dialogue_overlays (id, name, description, target_tree_id, mystery_id, modifications, nodes, conditions, priority, is_nsfw)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        description = EXCLUDED.description,
        target_tree_id = EXCLUDED.target_tree_id,
        mystery_id = EXCLUDED.mystery_id,
        modifications = EXCLUDED.modifications,
        nodes = EXCLUDED.nodes,
        conditions = EXCLUDED.conditions,
        priority = EXCLUDED.priority,
        is_nsfw = EXCLUDED.is_nsfw,
        updated_at = NOW()
      RETURNING id`,
    [data.id, data.name, data.description || null, data.target_tree_id, data.mission_id || null, JSON.stringify(data.modifications || []), JSON.stringify(data.nodes || {}), JSON.stringify(data.conditions || {}), data.priority || 0, data.is_nsfw || false]
  );
  return result.rows[0].id;
}

export async function upsertScene(data: any): Promise<string> {
  const districtName = data.district || 'Unknown';
  const districtSlug = districtName.toLowerCase().replace(/\s+/g, '-');
  await queryOLTP(
    `INSERT INTO districts (name, slug, x, y) VALUES ($1, $2, 0, 0) ON CONFLICT (name) DO NOTHING`,
    [districtName, districtSlug]
  );
  const availableDialogues = data.available_dialogues || [];
  const dialogArray = availableDialogues.length > 0 ? `{${availableDialogues.join(',')}}` : '{}';
  const baseMetadata = data.metadata || {};
  const sceneMetadata = {
    ...baseMetadata,
    ...(data.district_lore ? { district_lore: data.district_lore } : {}),
    ...(data.district_subzone ? { district_subzone: data.district_subzone } : {}),
  };
  const result = await queryOLTP(
    `INSERT INTO scenes (id, name, description, district_id, image_url, background_url, background_urls, image_urls, ambient_sound_url, mood, available_dialogues, metadata)
      VALUES ($1, $2, $3, (SELECT id FROM districts WHERE name = $4), $5, $6, $7, $8, $9, $10, $11, $12)
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        description = EXCLUDED.description,
        district_id = (SELECT id FROM districts WHERE name = $4),
        image_url = EXCLUDED.image_url,
        background_url = EXCLUDED.background_url,
        background_urls = EXCLUDED.background_urls,
        image_urls = EXCLUDED.image_urls,
        ambient_sound_url = EXCLUDED.ambient_sound_url,
        mood = EXCLUDED.mood,
        available_dialogues = EXCLUDED.available_dialogues,
        metadata = EXCLUDED.metadata,
        updated_at = NOW()
      RETURNING id`,
    [
      data.id, data.name, sanitizeText(data.description), districtName,
      data.image_url || null, data.background_url || null,
      JSON.stringify(data.background_urls || []),
      JSON.stringify(data.image_urls || []),
      data.ambient_sound_url || null,
      data.mood || null, dialogArray, JSON.stringify(sceneMetadata)
    ]
  );
  return result.rows[0].id;
}

export async function upsertGig(data: any): Promise<string> {
  const result = await queryOLTP(
    `INSERT INTO gigs (id, title, description, time_block_cost, credit_payout, reputation_target, reputation_reward, location_restriction_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (id) DO UPDATE SET
        title = EXCLUDED.title,
        description = EXCLUDED.description,
        time_block_cost = EXCLUDED.time_block_cost,
        credit_payout = EXCLUDED.credit_payout,
        reputation_target = EXCLUDED.reputation_target,
        reputation_reward = EXCLUDED.reputation_reward,
        location_restriction_id = EXCLUDED.location_restriction_id,
        updated_at = NOW()
      RETURNING id`,
    [data.id, data.title, sanitizeText(data.description), data.time_block_cost, data.credit_payout, data.reputation_target || null, data.reputation_reward || null, data.location_restriction_id || null]
  );
  return result.rows[0].id;
}

export async function upsertMystery(data: any): Promise<string> {
  const result = await queryOLTP(
    `INSERT INTO mysteries (id, title, description, status, expires_at, aftermath_payload)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (id) DO UPDATE SET
        title = EXCLUDED.title,
        description = EXCLUDED.description,
        status = EXCLUDED.status,
        expires_at = EXCLUDED.expires_at,
        aftermath_payload = EXCLUDED.aftermath_payload
      RETURNING id`,
    [data.id, data.title, sanitizeText(data.description), data.status || 'ACTIVE', data.expires_at || null, JSON.stringify(data.aftermath_payload ?? {})]
  );
  return result.rows[0].id;
}

/** Shown until an author supplies the real image. Served by the game client (client/public). */
const PLACEHOLDER_IMAGE_URL = '/placeholder.svg';

export async function upsertVaultItem(data: any): Promise<string> {
  const requiresSignedUrl = data.requires_signed_url !== undefined ? data.requires_signed_url : data.item_type === 'premium_cg';
  const result = await queryOLTP(
    `INSERT INTO vault_items (id, title, description, thumbnail_url, media_path, item_type, mystery_id, requires_signed_url)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (id) DO UPDATE SET
        title = EXCLUDED.title,
        description = EXCLUDED.description,
        thumbnail_url = EXCLUDED.thumbnail_url,
        media_path = EXCLUDED.media_path,
        item_type = EXCLUDED.item_type,
        mystery_id = EXCLUDED.mystery_id,
        requires_signed_url = EXCLUDED.requires_signed_url,
        updated_at = NOW()
      RETURNING id`,
    [data.id, data.title, sanitizeText(data.description), data.thumbnail_url || PLACEHOLDER_IMAGE_URL, data.media_path || '', data.item_type || 'clue', data.mission_id || null, requiresSignedUrl]
  );
  return result.rows[0].id;
}

export async function upsertShopItem(data: any): Promise<string> {
  const is_active = data.is_active ?? true;
  const result = await queryOLTP(
    `INSERT INTO shop_items (id, name, description, item_type, price, currency_type, asset_url, is_active)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        description = EXCLUDED.description,
        item_type = EXCLUDED.item_type,
        price = EXCLUDED.price,
        currency_type = EXCLUDED.currency_type,
        asset_url = EXCLUDED.asset_url,
        is_active = EXCLUDED.is_active,
        updated_at = NOW()
      RETURNING id`,
    [data.id, data.name, data.description || null, data.item_type, data.price, data.currency_type || 'gold_credits', data.asset_url || PLACEHOLDER_IMAGE_URL, is_active]
  );
  return result.rows[0].id;
}

export async function upsertMapTile(data: { district_id: string; x: number; y: number; terrain_type: string; base_image_url?: string; overlay_image_url?: string; rotation?: number; is_flipped?: boolean; metadata?: Record<string, unknown> }): Promise<string> {
  const result = await queryOLTP(
    `INSERT INTO map_tiles (district_id, x, y, terrain_type, base_image_url, overlay_image_url, rotation, is_flipped, metadata)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT (district_id, x, y) DO UPDATE SET
        terrain_type = EXCLUDED.terrain_type,
        base_image_url = EXCLUDED.base_image_url,
        overlay_image_url = EXCLUDED.overlay_image_url,
        rotation = EXCLUDED.rotation,
        is_flipped = EXCLUDED.is_flipped,
        metadata = EXCLUDED.metadata,
        updated_at = NOW()
      RETURNING id`,
    [
      data.district_id,
      data.x,
      data.y,
      data.terrain_type,
      data.base_image_url ?? null,
      data.overlay_image_url ?? null,
      data.rotation || 0,
      data.is_flipped || false,
      JSON.stringify(data.metadata || {}),
    ]
  );
  return result.rows[0].id;
}

export async function upsertStoryBeat(beat: { slug: string; label: string; order: number; description: string }): Promise<string> {
  await queryOLTP(
    `INSERT INTO story_beats (slug, label, "order", description)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (slug) DO UPDATE SET
       label       = EXCLUDED.label,
       "order"     = EXCLUDED."order",
       description = EXCLUDED.description,
       updated_at  = NOW()`,
    [beat.slug, beat.label, beat.order, beat.description]
  );
  return beat.slug;
}
