import * as yaml from 'js-yaml';
import type { ContentPlanItem, ContentType } from '@las-flores/shared';

type TemplateFn = (item: ContentPlanItem) => string;

function sanitizeSlug(slug: string): string {
  return slug.replace(/[^a-z0-9_-]/gi, '').toLowerCase() || 'untitled';
}

const YAML_OPTIONS = { lineWidth: -1, noRefs: true };

/** An empty node map counts as none. */
export function hasAuthoredNodes(item: ContentPlanItem): boolean {
  return Object.keys(item.fields.nodes ?? {}).length > 0;
}

const TEMPLATES: Record<ContentType, TemplateFn> = {
  character: (item) => {
    const slug = sanitizeSlug(item.slug);
    const userAssetPaths = (item.fields as any)?.asset_paths;
    return yaml.dump({
      id: item.id,
      name: item.name,
      ...(item.fields.title ? { title: item.fields.title } : {}),
      description: item.fields.description || 'TODO: Add description',
      metadata: {
        type: item.fields.metadata?.type || 'human',
        role: item.fields.metadata?.role || 'npc',
        faction: item.fields.metadata?.faction || 'TODO: Add faction',
        personality: item.fields.metadata?.personality || 'TODO: Add personality',
      },
      lore_path: (item.fields as any)?.lore_path || `${slug}.md`,
      narrative_path: (item.fields as any)?.narrative_path || `${slug}.md`,
      asset_paths: {
        portrait: userAssetPaths?.portrait ?? `${slug}__default.png`,
        biometric: userAssetPaths?.biometric ?? `${slug}__default.png`,
      },
    }, YAML_OPTIONS);
  },

  dialogue: (item) => {
    const slug = sanitizeSlug(item.slug);
    const startNodeId = item.fields.start_node_id || 'start';
    return yaml.dump({
      id: item.id,
      name: item.name,
      description: item.fields.description || 'TODO: Add description',
      start_node_id: startNodeId,
      // Without authored nodes, `text` is the whole dialogue: one ending node, not a TODO ending that validation rejects.
      nodes: hasAuthoredNodes(item) ? item.fields.nodes : {
        [startNodeId]: {
          id: startNodeId,
          type: 'narrator',
          text: item.fields.text || 'TODO: Add dialogue text',
          is_end: true,
        },
      },
      // GraphExporter puts edges to existing entities in these fields, so dropping them would lose the link.
      ...(item.fields.character_id ? { character_id: item.fields.character_id } : {}),
      ...(item.fields.scene_id ? { scene_id: item.fields.scene_id } : {}),
      ...(item.fields.mission_id ? { mission_id: item.fields.mission_id } : {}),
      ...(item.fields.dialogue_scope ? { dialogue_scope: item.fields.dialogue_scope } : {}),
      ...(item.fields.metadata ? { metadata: item.fields.metadata } : {}),
      lore_path: (item.fields as any)?.lore_path || `${slug}.md`,
    }, YAML_OPTIONS);
  },

  scene: (item) => {
    const slug = sanitizeSlug(item.slug);
    const userAssetPaths = (item.fields as any)?.asset_paths;
    return yaml.dump({
      id: item.id,
      name: item.name,
      description: item.fields.description || 'TODO: Add description',
      district: item.fields.district || 'TODO: Add district',
      district_lore: item.fields.district_lore || item.fields.district || 'TODO: Add district lore',
      district_subzone: item.fields.district_subzone || item.fields.district || 'TODO: Add district subzone',
      ...(item.fields.mood ? { mood: item.fields.mood } : {}),
      available_dialogues: [],
      lore_path: (item.fields as any)?.lore_path || `${slug}.md`,
      asset_paths: {
        background: userAssetPaths?.background ?? `${slug}__default.png`,
      },
    }, YAML_OPTIONS);
  },

  overlay: (item) => {
    const slug = sanitizeSlug(item.slug);
    const userAssetPaths = (item.fields as any)?.asset_paths;
    return yaml.dump({
      id: item.id,
      name: item.name,
      description: item.fields.description || 'TODO: Add description',
      target_tree_id: item.fields.target_tree_id || 'TODO: Add target dialogue tree UUID',
      modifications: [],
      lore_path: (item.fields as any)?.lore_path || `${slug}.md`,
      asset_paths: {
        background: userAssetPaths?.background ?? `${slug}__default.png`,
      },
    }, YAML_OPTIONS);
  },

  mission: (item) => {
    const slug = sanitizeSlug(item.slug);
    return yaml.dump({
      id: item.id,
      title: item.name,
      description: item.fields.description || 'TODO: Add description',
      status: 'ACTIVE',
      lore_path: (item.fields as any)?.lore_path || `${slug}.md`,
    }, YAML_OPTIONS);
  },

  story: (item) => yaml.dump({
    id: item.id,
    name: item.name,
    description: item.fields.description || 'TODO: Add description',
    beats: item.fields.beats || [],
  }, YAML_OPTIONS),

  shop_item: (item) => yaml.dump({
    id: item.id,
    name: item.name,
    description: item.fields.description || 'TODO: Add description',
    price: item.fields.price || 0,
    currency: item.fields.currency || 'credits',
  }, YAML_OPTIONS),

  district: (item) => yaml.dump({
    type: 'district',
    slug: item.slug.replace(/_/g, '-'),
    name: item.name,
    ...(item.fields.weather ? { weather: item.fields.weather } : {}),
  }, YAML_OPTIONS),

  location: (item) => {
    const slug = sanitizeSlug(item.slug);
    const userAssetPaths = (item.fields as any)?.asset_paths;
    return yaml.dump({
      id: item.id,
      type: 'location',
      name: item.name,
      description: item.fields.description || 'TODO: Add description',
      district: item.fields.district || 'TODO: Add district',
      tags: item.fields.tags || [],
      // Optional in the schema: omit when not authored rather than write a TODO that validation now rejects.
      ...(item.fields.history ? { history: item.fields.history } : {}),
      ...(item.fields.daytime ? { daytime: item.fields.daytime } : {}),
      ...(item.fields.nightlife ? { nightlife: item.fields.nightlife } : {}),
      important_places: item.fields.important_places || [],
      lore_path: (item.fields as any)?.lore_path || `${slug}.md`,
      asset_paths: {
        image: userAssetPaths?.image ?? `${slug}__default.png`,
        background: userAssetPaths?.background ?? `${slug}__default.png`,
      },
    }, YAML_OPTIONS);
  },

  map_tile: (item) => yaml.dump({
    id: item.id,
    district_id: item.fields.district_id || 'TODO: Add district UUID',
    x: item.fields.x || 0,
    y: item.fields.y || 0,
    terrain_type: item.fields.terrain_type || 'TODO: Add terrain type',
  }, YAML_OPTIONS),

  story_beat: (item) => yaml.dump({
    id: item.id,
    description: item.fields.description || 'TODO: Add description',
  }, YAML_OPTIONS),

  gig: (item) => yaml.dump({
    id: item.id,
    name: item.name,
    description: item.fields.description || 'TODO: Add description',
    reward: item.fields.reward || 'TODO: Add reward',
  }, YAML_OPTIONS),

  vault: (item) => yaml.dump({
    id: item.id,
    name: item.name,
    description: item.fields.description || 'TODO: Add description',
    item_type: item.fields.item_type || 'TODO: Add item type',
  }, YAML_OPTIONS),
};

export function generateYaml(item: ContentPlanItem): string {
  const template = TEMPLATES[item.type];
  if (!template) {
    throw new Error(`No template found for content type: ${item.type}`);
  }
  return template(item);
}

export function resolveFilePath(item: ContentPlanItem): string {
  // Allow explicit filePath override (used by district locations)
  if ((item as any).filePath) {
    return (item as any).filePath as string;
  }

  if (!/^[a-z0-9_]+$/.test(item.slug)) {
    throw new Error(`Invalid slug: ${item.slug}`);
  }

  const dirMap: Record<ContentType, string> = {
    character: 'characters',
    dialogue: 'dialogues',
    scene: 'scenes',
    overlay: 'overlays',
    mission: 'missions',
    story: 'stories',
    story_beat: 'story_beats',
    shop_item: 'shop',
    location: 'locations',
    district: 'districts',
    map_tile: 'maps',
    gig: 'gigs',
    vault: 'vault',
  };

  const dir = dirMap[item.type];
  if (!dir) throw new Error(`Cannot resolve directory for type: ${item.type}`);

  // Per-folder layout: content/<type_path>/<slug>/<prefix><slug>.yaml
  const prefixMap: Record<ContentType, string> = {
    character: 'char_',
    scene: 'scene_',
    location: 'location_',
    district: 'district_',
    overlay: 'overlay_',
    mission: 'mission_',
    dialogue: 'dialogue_',
    story: '',
    story_beat: '',
    shop_item: '',
    map_tile: '',
    gig: '',
    vault: '',
  };
  const prefix = prefixMap[item.type] || '';
  return `${dir}/${item.slug}/${prefix}${item.slug}.yaml`;
}
