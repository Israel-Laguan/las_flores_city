-- 110: mirror of db/migrations/oltp/011_plans.sql + 012_story_builder.sql for the legacy las_flores DB
-- (SC-E9 step 2). The story-builder runs on the legacy oltpPool, so its plan/audit tables move to planning.*
-- here; the baseline DB gets the same DDL from db/. Keep the two in sync until the legacy runner is retired (P4).
-- Differences from the baseline copies: no `OWNER TO owner` (that role only exists in the baseline DB).
-- No data is copied from the old public.* tables: the game is not live (no rows to preserve).

CREATE TABLE IF NOT EXISTS planning.plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT,
  description TEXT NOT NULL,
  plan_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft', 'proposed', 'approved', 'staged', 'migrated', 'verified', 'failed',
    'pending', 'staging', 'migrating', 'verifying', 'rejected'
  )),
  feedback_log JSONB NOT NULL DEFAULT '[]'::jsonb,
  verification_report JSONB,
  parent_plan_id UUID REFERENCES planning.plans (id) ON DELETE SET NULL,
  -- Monotonic amendment counter; touch-only updates (status, verification_report) never bump it.
  graph_revision INTEGER NOT NULL DEFAULT 0,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS plans_status_idx ON planning.plans (status);
CREATE INDEX IF NOT EXISTS plans_created_at_idx ON planning.plans (created_at DESC);
CREATE INDEX IF NOT EXISTS plans_parent_idx ON planning.plans (parent_plan_id);

-- One row per PlanDelta (api/contracts plan-delta.ts); (plan_id, position) is the dependency order.
CREATE TABLE IF NOT EXISTS planning.plan_deltas (
  plan_id UUID NOT NULL REFERENCES planning.plans (id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  entity_type TEXT NOT NULL CHECK (entity_type IN (
    'scene_def', 'scene_overlay', 'dialogue', 'flag', 'character', 'location', 'personality_pool',
    'fact', 'item', 'activity_def', 'mob_pool'
  )),
  entity_slug TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('ADD', 'MODIFY', 'DELETE')),
  payload JSONB CHECK (payload IS NULL OR jsonb_typeof(payload) = 'object'),
  base_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (plan_id, position)
);
CREATE INDEX IF NOT EXISTS plan_deltas_entity_idx ON planning.plan_deltas (entity_type, entity_slug);

DROP TRIGGER IF EXISTS _update_plans_updated_at ON planning.plans;
CREATE TRIGGER _update_plans_updated_at BEFORE UPDATE ON planning.plans
  FOR EACH ROW EXECUTE FUNCTION planning._set_updated_at();

REVOKE ALL ON TABLE planning.plans, planning.plan_deltas FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE planning.plans, planning.plan_deltas TO planning;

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
  plan_id UUID NOT NULL REFERENCES planning.plans (id) ON DELETE CASCADE,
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
  plan_id UUID REFERENCES planning.plans (id) ON DELETE SET NULL,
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
  plan_id UUID REFERENCES planning.plans (id) ON DELETE SET NULL,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (entity_type, entity_id, revision_number)
);
CREATE INDEX IF NOT EXISTS canon_revisions_entity_idx ON planning.canon_revisions (entity_type, entity_id, revision_number DESC);
CREATE INDEX IF NOT EXISTS canon_revisions_patch_idx ON planning.canon_revisions (applied_patch_id);

CREATE TABLE IF NOT EXISTS planning.conflict_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id UUID REFERENCES planning.plans (id) ON DELETE CASCADE,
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
  plan_id UUID NOT NULL REFERENCES planning.plans (id) ON DELETE CASCADE,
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

REVOKE ALL ON TABLE planning.admin_events, planning.job_runs, planning.patches, planning.canon_revisions,
  planning.conflict_reports, planning.critique_annotations FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE planning.admin_events, planning.job_runs, planning.patches,
  planning.canon_revisions, planning.conflict_reports, planning.critique_annotations TO planning;

-- claims/evidence/entity_aliases stay in the legacy schema: detach their FKs from the retired tables so
-- plan/patch ids that now live in planning.* remain valid references (opaque UUIDs).
ALTER TABLE IF EXISTS claims DROP CONSTRAINT IF EXISTS claims_plan_id_fkey;
ALTER TABLE IF EXISTS claims DROP CONSTRAINT IF EXISTS claims_patch_id_fkey;
