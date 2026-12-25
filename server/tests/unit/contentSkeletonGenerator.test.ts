/* eslint-disable max-lines-per-function */
import { generateYaml, resolveFilePath } from '../../src/services/ContentSkeletonGenerator.js';
import * as yaml from 'js-yaml';
import { findPlaceholderPaths } from '../../src/content/placeholders.js';
import type { ContentPlanItem } from '@las-flores/shared';

const createItem = (overrides: Partial<ContentPlanItem> = {}): ContentPlanItem => ({
  id: '12345678-1234-1234-1234-123456789012',
  type: 'character',
  action: 'create',
  name: 'Test Item',
  slug: 'test_item',
  fields: {},
  assetNeeds: [],
  dependsOn: [],
  ...overrides,
});

describe('ContentSkeletonGenerator', () => {
  describe('generateYaml', () => {
    it('should generate valid character YAML', () => {
      const item = createItem({
        type: 'character',
        name: 'Diego',
        slug: 'diego',
        fields: { description: 'A bartender', title: 'Bartender', metadata: { type: 'human', role: 'npc' } },
      });
      const result = generateYaml(item);
      expect(result).toContain('name: Diego');
      expect(result).toContain('id:');
      expect(result).toContain('description: A bartender');
    });

    it('should generate valid dialogue YAML with nodes', () => {
      const item = createItem({
        type: 'dialogue',
        name: 'Diego intro',
        slug: 'diego_intro',
        fields: { text: 'Hello there!' },
      });
      const result = generateYaml(item);
      expect(result).toContain('start_node_id: start');
      expect(result).toContain('nodes:');
      expect(result).toContain('Hello there!');
    });

    it('makes a text-only dialogue one ending node, with no placeholder ending', () => {
      const item = createItem({ type: 'dialogue', fields: { description: 'd', text: 'Hello there!' } });
      const data = yaml.load(generateYaml(item)) as any;
      expect(data.nodes).toEqual({ start: { id: 'start', type: 'narrator', text: 'Hello there!', is_end: true } });
      expect(findPlaceholderPaths(data)).toEqual([]);
    });

    it('still writes a placeholder for a dialogue with no text and no nodes', () => {
      const item = createItem({ type: 'dialogue', fields: { description: 'd' } });
      expect(findPlaceholderPaths(yaml.load(generateYaml(item)))).toEqual(['nodes.start.text']);
    });

    it('should generate valid scene YAML', () => {
      const item = createItem({
        type: 'scene',
        name: 'Central Plaza',
        slug: 'central_plaza',
        fields: { district: 'downtown', mood: 'vibrant' },
      });
      const result = generateYaml(item);
      expect(result).toContain('name: Central Plaza');
      expect(result).toContain('district: downtown');
      expect(result).toContain('mood: vibrant');
    });

    it('should generate valid overlay YAML', () => {
      const item = createItem({
        type: 'overlay',
        name: 'Diego overlay',
        slug: 'diego_overlay',
        fields: { target_tree_id: '12345678-1234-1234-1234-123456789012' },
      });
      const result = generateYaml(item);
      expect(result).toContain('target_tree_id:');
      expect(result).toContain('modifications: []');
    });

    it('should generate valid mission YAML', () => {
      const item = createItem({
        type: 'mission',
        name: 'Find the artifact',
        slug: 'find_artifact',
        fields: { description: 'Search for the ancient artifact' },
      });
      const result = generateYaml(item);
      expect(result).toContain('title: Find the artifact');
      expect(result).toContain('status: ACTIVE');
    });

    it('should generate valid story YAML', () => {
      const item = createItem({
        type: 'story',
        name: 'Main Quest',
        slug: 'main_quest',
        fields: { beats: ['beat1', 'beat2'] },
      });
      const result = generateYaml(item);
      expect(result).toContain('name: Main Quest');
      expect(result).toContain('beats:');
    });

    it('should generate valid shop_item YAML', () => {
      const item = createItem({
        type: 'shop_item',
        name: 'Health Potion',
        slug: 'health_potion',
        fields: { price: 100, currency: 'credits' },
      });
      const result = generateYaml(item);
      expect(result).toContain('name: Health Potion');
      expect(result).toContain('price: 100');
    });

    it('should generate valid location YAML', () => {
      const item = createItem({
        type: 'location',
        name: 'Plaza',
        slug: 'plaza',
        fields: { district: 'downtown', tags: ['landmark'] },
      });
      const result = generateYaml(item);
      expect(result).toContain('name: Plaza');
      expect(result).toContain('type: location');
      expect(result).toContain('district: downtown');
    });

    it('should generate valid map_tile YAML', () => {
      const item = createItem({
        type: 'map_tile',
        name: 'tile_0_0',
        slug: 'tile_0_0',
        fields: { district_id: '12345678-1234-1234-1234-123456789012', x: 0, y: 0, terrain_type: 'cobblestone' },
      });
      const result = generateYaml(item);
      expect(result).toContain('terrain_type: cobblestone');
      expect(result).toContain('x: 0');
    });

    it('should generate valid story_beat YAML', () => {
      const item = createItem({
        type: 'story_beat',
        name: 'City Arrival',
        slug: 'city_arrival',
        fields: { description: 'Player arrives in the city' },
      });
      const result = generateYaml(item);
      expect(result).toContain('description: Player arrives in the city');
    });

    it('should generate valid gig YAML', () => {
      const item = createItem({
        type: 'gig',
        name: 'Delivery Job',
        slug: 'delivery_job',
        fields: { time_block_cost: 4, credit_payout: 500 },
      });
      const result = generateYaml(item);
      expect(result).toContain('title: Delivery Job');
      expect(result).toContain('credit_payout: 500');
    });

    it('should generate valid vault YAML', () => {
      const item = createItem({
        type: 'vault',
        name: 'Ancient Key',
        slug: 'ancient_key',
        fields: { item_type: 'key' },
      });
      const result = generateYaml(item);
      expect(result).toContain('title: Ancient Key');
      expect(result).toContain('item_type: key');
    });

    it('should use TODO placeholders for missing fields', () => {
      const item = createItem({ type: 'character', fields: {} });
      const result = generateYaml(item);
      expect(result).toContain('TODO:');
    });

    it('omits optional location prose instead of writing TODO placeholders', () => {
      const item = createItem({ type: 'location', fields: { description: 'd', district: 'x' } });
      const result = generateYaml(item);
      expect(result).not.toMatch(/history|daytime|nightlife/);
      expect(generateYaml(createItem({ type: 'location', fields: { description: 'd', district: 'x', history: 'Old docks.' } }))).toContain('history: Old docks.');
    });

    it('should generate asset_paths for character', () => {
      const item = createItem({
        type: 'character',
        name: 'Diego',
        slug: 'diego',
        fields: {},
      });
      const result = generateYaml(item);
      expect(result).toContain('asset_paths:');
      expect(result).toContain('portrait: diego__default.png');
      expect(result).toContain('biometric: diego__default.png');
    });

    it('should generate asset_paths for scene', () => {
      const item = createItem({
        type: 'scene',
        name: 'Central Plaza',
        slug: 'central_plaza',
        fields: {},
      });
      const result = generateYaml(item);
      expect(result).toContain('asset_paths:');
      expect(result).toContain('background: central_plaza__default.png');
    });

    it('should generate asset_paths for location', () => {
      const item = createItem({
        type: 'location',
        name: 'Plaza',
        slug: 'plaza',
        fields: {},
      });
      const result = generateYaml(item);
      expect(result).toContain('asset_paths:');
      expect(result).toContain('image: plaza__default.png');
      expect(result).toContain('background: plaza__default.png');
    });

    it('should generate asset_paths for overlay', () => {
      const item = createItem({
        type: 'overlay',
        name: 'Diego overlay',
        slug: 'diego_overlay',
        fields: {},
      });
      const result = generateYaml(item);
      expect(result).toContain('asset_paths:');
      expect(result).toContain('background: diego_overlay__default.png');
    });
  });

  describe('resolveFilePath', () => {
    it('should resolve character file path with char_ prefix', () => {
      const item = createItem({ type: 'character', slug: 'diego' });
      expect(resolveFilePath(item)).toBe('characters/diego/char_diego.yaml');
    });

    it('should resolve dialogue file path with dialogue_ prefix', () => {
      const item = createItem({ type: 'dialogue', slug: 'welcome' });
      expect(resolveFilePath(item)).toBe('dialogues/welcome/dialogue_welcome.yaml');
    });

    it('should resolve scene file path with scene_ prefix', () => {
      const item = createItem({ type: 'scene', slug: 'central_plaza' });
      expect(resolveFilePath(item)).toBe('scenes/central_plaza/scene_central_plaza.yaml');
    });

    it('should resolve overlay file path with overlay_ prefix', () => {
      const item = createItem({ type: 'overlay', slug: 'diego_overlay' });
      expect(resolveFilePath(item)).toBe('overlays/diego_overlay/overlay_diego_overlay.yaml');
    });

    it('should resolve mission file path with mission_ prefix', () => {
      const item = createItem({ type: 'mission', slug: 'find_artifact' });
      expect(resolveFilePath(item)).toBe('missions/find_artifact/mission_find_artifact.yaml');
    });

    it('should resolve story file path', () => {
      const item = createItem({ type: 'story', slug: 'main_quest' });
      expect(resolveFilePath(item)).toBe('stories/main_quest/main_quest.yaml');
    });

    it('should resolve shop_item file path', () => {
      const item = createItem({ type: 'shop_item', slug: 'health_potion' });
      expect(resolveFilePath(item)).toBe('shop/health_potion/health_potion.yaml');
    });

    it('should resolve location file path with location_ prefix', () => {
      const item = createItem({ type: 'location', slug: 'plaza' });
      expect(resolveFilePath(item)).toBe('locations/plaza/location_plaza.yaml');
    });

    it('should resolve map_tile file path', () => {
      const item = createItem({ type: 'map_tile', slug: 'tile_0_0' });
      expect(resolveFilePath(item)).toBe('maps/tile_0_0/tile_0_0.yaml');
    });

    it('should resolve story_beat file path', () => {
      const item = createItem({ type: 'story_beat', slug: 'city_arrival' });
      expect(resolveFilePath(item)).toBe('story_beats/city_arrival/story_beat_city_arrival.yaml');
    });

    it('should resolve gig file path', () => {
      const item = createItem({ type: 'gig', slug: 'delivery_job' });
      expect(resolveFilePath(item)).toBe('gigs/delivery_job/delivery_job.yaml');
    });

    it('should resolve vault file path', () => {
      const item = createItem({ type: 'vault', slug: 'ancient_key' });
      expect(resolveFilePath(item)).toBe('vault/ancient_key/ancient_key.yaml');
    });
  });
});
