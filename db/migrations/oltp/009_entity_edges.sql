-- 009: SC-E7 planning.entity_edges projection table + pg_trgm indexes for alias hints.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS planning.entity_edges (
  edge_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  from_type TEXT NOT NULL CHECK (from_type <> ''),
  from_slug TEXT NOT NULL CHECK (from_slug <> ''),
  edge_kind TEXT NOT NULL CHECK (edge_kind <> ''),
  to_type TEXT NOT NULL CHECK (to_type <> ''),
  to_slug TEXT NOT NULL CHECK (to_slug <> ''),
  attrs JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(attrs) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (from_type, from_slug, edge_kind, to_type, to_slug, attrs)
);

CREATE INDEX IF NOT EXISTS entity_edges_from_idx
  ON planning.entity_edges (from_type, from_slug, edge_kind);
CREATE INDEX IF NOT EXISTS entity_edges_to_idx
  ON planning.entity_edges (to_type, to_slug, edge_kind);
CREATE INDEX IF NOT EXISTS entity_edges_kind_idx
  ON planning.entity_edges (edge_kind);

-- pg_trgm GIN indexes for fuzzy alias hints on canon planning tables.
CREATE INDEX IF NOT EXISTS characters_slug_trgm_idx ON planning.characters USING GIN (slug gin_trgm_ops);
CREATE INDEX IF NOT EXISTS characters_name_trgm_idx ON planning.characters USING GIN (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS locations_slug_trgm_idx ON planning.locations USING GIN (slug gin_trgm_ops);
CREATE INDEX IF NOT EXISTS locations_name_trgm_idx ON planning.locations USING GIN (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS flag_definitions_slug_trgm_idx ON planning.flag_definitions USING GIN (slug gin_trgm_ops);
CREATE INDEX IF NOT EXISTS scene_defs_slug_trgm_idx ON planning.scene_defs USING GIN (slug gin_trgm_ops);

DROP TRIGGER IF EXISTS _update_entity_edges_updated_at ON planning.entity_edges;
CREATE TRIGGER _update_entity_edges_updated_at
  BEFORE UPDATE ON planning.entity_edges
  FOR EACH ROW EXECUTE FUNCTION planning._set_updated_at();

ALTER TABLE planning.entity_edges OWNER TO owner;
REVOKE ALL ON TABLE planning.entity_edges FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE planning.entity_edges TO planning;
