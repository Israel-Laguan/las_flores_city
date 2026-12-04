-- 012: story-builder support tables in planning.* (SC-E9 P0c, step 1), consolidated from legacy migrations
-- 053/087-091 (admin_events), 062/074 (job_runs), 064 (patches, canon_revisions), 069 (conflict_reports),
-- 070/073/084 (critique_annotations). Legacy `users(id)` FKs become opaque UUIDs (no users table here).
-- Not carried over yet (decide in step 2): entity_aliases (069) and claims (066).
CREATE TABLE IF NOT EXISTS planning.admin_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'plan_created', 'plan_refined', 'plan_staged', 'plan_migrated', 'plan_verified', 'plan_failed', 'plan_solidified',
    'user_role_changed', 'settings_updated', 'placeholders_filled',
    'patch_created', 'patch_applied', 'patch_rejected', 'patch_rolled_back',
    'claim_created', 'claim_updated',
    'plan_analyzed', 'plan_annotation_status', 'plan_chat_reply', 'plan_delta_applied', 'plan_delta_discarded',
    'plan_rejected', 'plan_deleted', 'plan_intake'
  )),
  event_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  plan_id UUID,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS admin_events_type_idx ON planning.admin_events (event_type);
CREATE INDEX IF NOT EXISTS admin_events_plan_idx ON planning.admin_events (plan_id);
CREATE INDEX IF NOT EXISTS admin_events_created_idx ON planning.admin_events (created_at);

CREATE TABLE IF NOT EXISTS planning.job_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id UUID NOT NULL REFERENCES planning.plans (plan_id) ON DELETE CASCADE,
  job_type TEXT NOT NULL CHECK (job_type IN ('solidify', 'plan_fill', 'asset_generation')),
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'resumable', 'succeeded', 'failed')),
  attempt INTEGER NOT NULL DEFAULT 1 CHECK (attempt >= 1),
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
  stage TEXT,
  committed_stages JSONB NOT NULL DEFAULT '[]'::jsonb,
  partial_result JSONB,
  error TEXT,
  next_retry_at TIMESTAMPTZ,
  run_token UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS job_runs_plan_idx ON planning.job_runs (plan_id, job_type);
CREATE INDEX IF NOT EXISTS job_runs_status_idx ON planning.job_runs (status);
CREATE INDEX IF NOT EXISTS job_runs_next_retry_idx ON planning.job_runs (next_retry_at);

CREATE TABLE IF NOT EXISTS planning.patches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id UUID REFERENCES planning.plans (plan_id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT,
  patch_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'applied', 'rejected', 'rolled_back')),
  conflict_reason TEXT,
  applied_by UUID,
  applied_at TIMESTAMPTZ,
  rejected_at TIMESTAMPTZ,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS patches_plan_idx ON planning.patches (plan_id);
CREATE INDEX IF NOT EXISTS patches_status_idx ON planning.patches (status);
CREATE INDEX IF NOT EXISTS patches_created_idx ON planning.patches (created_at DESC);

CREATE TABLE IF NOT EXISTS planning.canon_revisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type TEXT NOT NULL,
  entity_id UUID NOT NULL,
  revision_number INTEGER NOT NULL,
  content_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  applied_patch_id UUID REFERENCES planning.patches (id) ON DELETE SET NULL,
  plan_id UUID REFERENCES planning.plans (plan_id) ON DELETE SET NULL,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (entity_type, entity_id, revision_number)
);
CREATE INDEX IF NOT EXISTS canon_revisions_entity_idx ON planning.canon_revisions (entity_type, entity_id, revision_number DESC);
CREATE INDEX IF NOT EXISTS canon_revisions_patch_idx ON planning.canon_revisions (applied_patch_id);

CREATE TABLE IF NOT EXISTS planning.conflict_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id UUID REFERENCES planning.plans (plan_id) ON DELETE CASCADE,
  patch_id UUID REFERENCES planning.patches (id) ON DELETE SET NULL,
  checked_scope JSONB NOT NULL DEFAULT '[]'::jsonb,
  findings JSONB NOT NULL DEFAULT '[]'::jsonb,
  passed BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS conflict_reports_plan_idx ON planning.conflict_reports (plan_id, created_at DESC);

CREATE TABLE IF NOT EXISTS planning.critique_annotations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type TEXT NOT NULL CHECK (type IN ('conflict', 'suggestion')),
  severity TEXT NOT NULL CHECK (severity IN ('error', 'warning', 'info')),
  description TEXT NOT NULL,
  evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
  related_entities JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- entity | cross_entity | cross_mission (LLM critique passes) or intake (fail-open plan-intake note).
  scope TEXT NOT NULL DEFAULT 'entity' CHECK (scope IN ('entity', 'cross_entity', 'cross_mission', 'intake')),
  ai_model TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'addressed', 'dismissed')),
  plan_id UUID NOT NULL REFERENCES planning.plans (plan_id) ON DELETE CASCADE,
  item_ids TEXT[] NOT NULL DEFAULT '{}',
  is_marker BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS critique_annotations_plan_idx ON planning.critique_annotations (plan_id, created_at DESC);
CREATE INDEX IF NOT EXISTS critique_annotations_status_idx ON planning.critique_annotations (status);
CREATE INDEX IF NOT EXISTS critique_annotations_cache_idx
  ON planning.critique_annotations (plan_id, scope, input_hash, ai_model) WHERE status <> 'dismissed';

DROP TRIGGER IF EXISTS _update_job_runs_updated_at ON planning.job_runs;
CREATE TRIGGER _update_job_runs_updated_at BEFORE UPDATE ON planning.job_runs
  FOR EACH ROW EXECUTE FUNCTION planning._set_updated_at();
DROP TRIGGER IF EXISTS _update_patches_updated_at ON planning.patches;
CREATE TRIGGER _update_patches_updated_at BEFORE UPDATE ON planning.patches
  FOR EACH ROW EXECUTE FUNCTION planning._set_updated_at();

ALTER TABLE planning.admin_events OWNER TO owner;
ALTER TABLE planning.job_runs OWNER TO owner;
ALTER TABLE planning.patches OWNER TO owner;
ALTER TABLE planning.canon_revisions OWNER TO owner;
ALTER TABLE planning.conflict_reports OWNER TO owner;
ALTER TABLE planning.critique_annotations OWNER TO owner;
REVOKE ALL ON TABLE planning.admin_events, planning.job_runs, planning.patches, planning.canon_revisions,
  planning.conflict_reports, planning.critique_annotations FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE planning.admin_events, planning.job_runs, planning.patches,
  planning.canon_revisions, planning.conflict_reports, planning.critique_annotations TO planning;
