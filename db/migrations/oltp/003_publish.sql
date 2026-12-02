-- Baseline 003: publish.* (the planning->runtime seam). Folds legacy 104/105/107 (pool artifact types in the CHECKs).
CREATE TABLE publish.artifacts (
  artifact_id TEXT PRIMARY KEY CHECK (artifact_id ~ '^[0-9a-f]{64}$'),
  artifact_type TEXT NOT NULL
    CHECK (artifact_type IN ('scene', 'dialogue', 'mission', 'character', 'overlay', 'personality_pool', 'character_pools')),
  name TEXT NOT NULL CHECK (name <> ''),
  manifest_version INTEGER NOT NULL CHECK (manifest_version = 1),
  payload TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  dependencies TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT artifacts_hash_matches_payload CHECK (artifact_id = encode(sha256(convert_to(payload, 'UTF8')), 'hex')),
  CONSTRAINT artifacts_size_matches_payload CHECK (size_bytes = octet_length(convert_to(payload, 'UTF8'))),
  CONSTRAINT artifacts_payload_is_json CHECK (payload::jsonb IS NOT NULL)
);
CREATE TABLE publish.revisions (
  revision_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_revision_id UUID REFERENCES publish.revisions (revision_id),
  manifest_hash TEXT NOT NULL CHECK (manifest_hash ~ '^[0-9a-f]{64}$'),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE publish.revision_entries (
  revision_id UUID NOT NULL REFERENCES publish.revisions (revision_id),
  artifact_type TEXT NOT NULL
    CHECK (artifact_type IN ('scene', 'dialogue', 'mission', 'character', 'overlay', 'personality_pool', 'character_pools')),
  name TEXT NOT NULL CHECK (name <> ''),
  artifact_id TEXT NOT NULL REFERENCES publish.artifacts (artifact_id),
  PRIMARY KEY (revision_id, artifact_type, name)
);
CREATE INDEX revision_entries_artifact_idx ON publish.revision_entries (artifact_id);
CREATE TABLE publish.active_revision (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  revision_id UUID NOT NULL REFERENCES publish.revisions (revision_id),
  flipped_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE publish.revision_flips (
  flip_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  from_revision_id UUID REFERENCES publish.revisions (revision_id),
  to_revision_id UUID NOT NULL REFERENCES publish.revisions (revision_id),
  flipped_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

REVOKE ALL ON ALL TABLES IN SCHEMA publish FROM PUBLIC;
GRANT SELECT, INSERT ON publish.artifacts, publish.revisions, publish.revision_entries, publish.revision_flips TO planning;
GRANT SELECT, INSERT, UPDATE ON publish.active_revision TO planning;
GRANT SELECT ON publish.artifacts, publish.revisions, publish.revision_entries, publish.active_revision TO runtime;
