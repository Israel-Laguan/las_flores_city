-- Baseline 002: planning.* (clean CREATEs; folds legacy 096/097/101/106 and the planning-facing 098/102-103 columns).
CREATE TABLE planning.flag_definitions (
  slug TEXT PRIMARY KEY,
  meaning TEXT NOT NULL,
  semantics TEXT NOT NULL CHECK (semantics IN ('latching', 'tracking')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  retired_at TIMESTAMPTZ
);
CREATE INDEX flag_definitions_active_semantics_idx ON planning.flag_definitions (semantics, created_at) WHERE retired_at IS NULL;

CREATE FUNCTION planning._validate_flag_slug() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.slug = '' OR length(NEW.slug) > 256 THEN
    RAISE EXCEPTION 'flag slug must be non-empty and at most 256 characters: %', NEW.slug;
  END IF;
  IF NEW.slug ~ '^[0-9]' OR NEW.slug ~ '[^a-zA-Z0-9_]' THEN
    RAISE EXCEPTION 'flag slug must start with a letter or underscore and contain only letters, digits, and underscores: %', NEW.slug;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER _check_flag_slug BEFORE INSERT OR UPDATE ON planning.flag_definitions
  FOR EACH ROW EXECUTE FUNCTION planning._validate_flag_slug();
CREATE TRIGGER _update_flag_definitions_updated_at BEFORE UPDATE ON planning.flag_definitions
  FOR EACH ROW EXECUTE FUNCTION planning._set_updated_at();

-- Slug-keyed canon tables share one shape: contract JSON payload + sha256 content_hash; never deleted (retired_at).
CREATE TABLE planning.scene_defs (
  slug TEXT PRIMARY KEY CHECK (slug <> '' AND length(slug) <= 256 AND slug ~ '^[A-Za-z_][A-Za-z0-9_]*$'),
  schema_version INTEGER NOT NULL CHECK (schema_version > 0),
  payload JSONB NOT NULL CHECK ((payload ->> 'slug' = slug) IS TRUE),
  content_hash TEXT NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  retired_at TIMESTAMPTZ
);
CREATE TABLE planning.scene_overlays (
  slug TEXT PRIMARY KEY CHECK (slug <> '' AND length(slug) <= 256 AND slug ~ '^[A-Za-z_][A-Za-z0-9_]*$'),
  base_scene_slug TEXT NOT NULL REFERENCES planning.scene_defs (slug),
  priority INTEGER NOT NULL DEFAULT 0,
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  content_hash TEXT NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  retired_at TIMESTAMPTZ
);
CREATE INDEX scene_overlays_base_priority_idx ON planning.scene_overlays (base_scene_slug, priority, slug);
CREATE TABLE planning.personality_pools (
  slug TEXT PRIMARY KEY CHECK (slug <> '' AND length(slug) <= 256 AND slug ~ '^[A-Za-z_][A-Za-z0-9_]*$'),
  schema_version INTEGER NOT NULL CHECK (schema_version > 0),
  payload JSONB NOT NULL CHECK ((payload ->> 'slug' = slug) IS TRUE),
  content_hash TEXT NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  retired_at TIMESTAMPTZ
);
CREATE TABLE planning.character_pools (
  character_slug TEXT NOT NULL CHECK (character_slug <> '' AND length(character_slug) <= 256 AND character_slug ~ '^[A-Za-z_][A-Za-z0-9_]*$'),
  pool_slug TEXT NOT NULL REFERENCES planning.personality_pools (slug),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (character_slug, pool_slug)
);
CREATE INDEX character_pools_pool_idx ON planning.character_pools (pool_slug, character_slug);

-- SC-315 importer targets (content/ -> planning.*, one-way). Written only by the importer.
CREATE TABLE planning.districts (
  slug TEXT PRIMARY KEY CHECK (slug ~ '^[a-z0-9_-]+$' AND length(slug) <= 50),
  name TEXT,
  weather TEXT,
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  content_hash TEXT NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  retired_at TIMESTAMPTZ
);
-- kind: 'scene' = content/scenes/* (SC-S12: scenes stay locations), 'district_location' = district location lore files.
CREATE TABLE planning.locations (
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9_-]+$' AND length(slug) <= 100),
  kind TEXT NOT NULL CHECK (kind IN ('scene', 'district_location')),
  content_id UUID NOT NULL,
  name TEXT NOT NULL,
  district_slug TEXT,
  weather TEXT,
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  content_hash TEXT NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  retired_at TIMESTAMPTZ,
  PRIMARY KEY (kind, slug) -- a scene and a district location may share a slug (e.g. far_south)
);
CREATE UNIQUE INDEX locations_content_id_idx ON planning.locations (content_id);
CREATE INDEX locations_district_idx ON planning.locations (district_slug);
CREATE TABLE planning.characters (
  slug TEXT PRIMARY KEY CHECK (slug ~ '^[a-z0-9_-]+$' AND length(slug) <= 100),
  content_id UUID NOT NULL,
  name TEXT NOT NULL,
  physical_description TEXT,
  psychological_description TEXT,
  background_and_role TEXT[],
  birth_year INTEGER,
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  content_hash TEXT NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  retired_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX characters_content_id_idx ON planning.characters (content_id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['scene_defs', 'scene_overlays', 'personality_pools', 'districts', 'locations', 'characters'] LOOP
    EXECUTE format('CREATE TRIGGER _update_%1$s_updated_at BEFORE UPDATE ON planning.%1$I FOR EACH ROW EXECUTE FUNCTION planning._set_updated_at()', t);
  END LOOP;
END
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA planning FROM PUBLIC;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA planning TO planning;
ALTER DEFAULT PRIVILEGES IN SCHEMA planning GRANT ALL ON TABLES TO planning;
GRANT USAGE ON SCHEMA runtime TO planning; -- planning writes runtime.flag_state (below)
