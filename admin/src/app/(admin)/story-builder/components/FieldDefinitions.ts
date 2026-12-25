export interface FieldDefinition {
  label: string;
  key: string;
  placeholder?: string;
  multiline?: boolean;
  maxLength?: number;
  /** Stored as a number: content validation rejects numeric strings. */
  numeric?: boolean;
}

export const FIELD_DEFINITIONS: Record<string, FieldDefinition[]> = {
  character: [
    { label: 'Name', key: 'name', placeholder: 'Character name' },
    { label: 'Title', key: 'title', placeholder: 'e.g. Bartender at The Neon Flask' },
    { label: 'Description', key: 'description', multiline: true, maxLength: 1000 },
    { label: 'Personality', key: 'metadata.personality', placeholder: 'e.g. reluctant_hero' },
    { label: 'Faction', key: 'metadata.faction', placeholder: 'e.g. independent' },
    { label: 'Role', key: 'metadata.role', placeholder: 'e.g. npc' },
    { label: 'Lore Path', key: 'lore_path', placeholder: 'figures/name/name.md' },
    { label: 'Narrative Path', key: 'narrative_path', placeholder: 'characters/char_name.md' },
  ],
  scene: [
    { label: 'Name', key: 'name', placeholder: 'Scene name' },
    { label: 'District', key: 'district', placeholder: 'e.g. downtown' },
    { label: 'Mood', key: 'mood', placeholder: 'e.g. bustling, tense, mysterious' },
    { label: 'Description', key: 'description', multiline: true, maxLength: 1000 },
    { label: 'Lore Path', key: 'lore_path', placeholder: 'landmarks/name.md' },
    { label: 'Narrative Path', key: 'narrative_path', placeholder: 'scenes/scene_name.md' },
  ],
  dialogue: [
    { label: 'Name', key: 'name', placeholder: 'Dialogue name' },
    { label: 'Description', key: 'description', multiline: true, maxLength: 500 },
    { label: 'Lore Path', key: 'lore_path', placeholder: 'figures/name/name.md' },
    { label: 'Narrative Path', key: 'narrative_path', placeholder: 'dialogues/dialog_name.md' },
  ],
  mission: [
    { label: 'Title', key: 'title', placeholder: 'Mission title' },
    { label: 'Description', key: 'description', multiline: true, maxLength: 1000 },
    { label: 'Lore Path', key: 'lore_path', placeholder: 'stories/name.md' },
    { label: 'Narrative Path', key: 'narrative_path', placeholder: 'missions/mission_name.md' },
  ],
  location: [
    { label: 'Name', key: 'name', placeholder: 'Location name' },
    { label: 'District', key: 'district', placeholder: 'e.g. central' },
    { label: 'Description', key: 'description', multiline: true, maxLength: 1000 },
    { label: 'Lore Path', key: 'lore_path', placeholder: 'landmarks/name.md' },
    { label: 'Narrative Path', key: 'narrative_path', placeholder: 'locations/location_name.md' },
  ],
  story: [
    { label: 'Name', key: 'name', placeholder: 'Story name' },
    { label: 'Description', key: 'description', multiline: true, maxLength: 1000 },
  ],
  shop_item: [
    { label: 'Name', key: 'name', placeholder: 'Item name' },
    { label: 'Description', key: 'description', multiline: true, maxLength: 500 },
    { label: 'Item Type', key: 'item_type', placeholder: 'ui_theme, avatar_border or character_skin' },
    { label: 'Price', key: 'price', placeholder: 'e.g. 100', numeric: true },
    { label: 'Currency', key: 'currency_type', placeholder: 'credits or gold_credits' },
    { label: 'Image URL', key: 'asset_url', placeholder: 'Leave empty to use a placeholder image' },
  ],
  gig: [
    { label: 'Name', key: 'name', placeholder: 'Gig name' },
    { label: 'Description', key: 'description', multiline: true, maxLength: 1000 },
    { label: 'Time Block Cost', key: 'time_block_cost', placeholder: '1 to 48', numeric: true },
    { label: 'Credit Payout', key: 'credit_payout', placeholder: 'e.g. 80', numeric: true },
  ],
  vault: [
    { label: 'Name', key: 'name', placeholder: 'Vault item name' },
    { label: 'Description', key: 'description', multiline: true, maxLength: 500 },
    { label: 'Item Type', key: 'item_type', placeholder: 'clue, memento or premium_cg' },
    { label: 'Thumbnail URL', key: 'thumbnail_url', placeholder: 'Leave empty to use a placeholder image' },
    { label: 'Media Path', key: 'media_path', placeholder: 'e.g. /vault/item.png; may be empty at first' },
  ],
  overlay: [
    { label: 'Name', key: 'name', placeholder: 'Overlay name' },
    { label: 'Description', key: 'description', multiline: true, maxLength: 500 },
    { label: 'Lore Path', key: 'lore_path', placeholder: 'stories/name.md' },
  ],
  story_beat: [
    { label: 'Description', key: 'description', multiline: true, maxLength: 500 },
    { label: 'Order', key: 'metadata.order', placeholder: 'Whole number no other beat uses', numeric: true },
  ],
  map_tile: [
    { label: 'Terrain Type', key: 'terrain_type', placeholder: 'e.g. street, building, park' },
  ],
};

export function getFieldsForType(type: string): FieldDefinition[] {
  return FIELD_DEFINITIONS[type] || [
    { label: 'Name', key: 'name', placeholder: 'Name' },
    { label: 'Description', key: 'description', multiline: true },
  ];
}
