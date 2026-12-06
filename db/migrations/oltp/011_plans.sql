-- 011: planning.plans + planning.plan_deltas (SC-E9 P0c, step 1). Plan storage for the scene-shaped intake.
-- `plans.id` matches legacy content_plans.id. `plans` carries the columns the story-builder read from legacy content_plans (plan_json, feedback_log,
-- verification_report, parent_plan_id, graph_revision) so re-pointing it is a table-name change, not a rewrite.
-- created_by is an opaque UUID (no FK): admin users live in the legacy database, not in identity.*.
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

ALTER TABLE planning.plans OWNER TO owner;
ALTER TABLE planning.plan_deltas OWNER TO owner;
REVOKE ALL ON TABLE planning.plans, planning.plan_deltas FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE planning.plans, planning.plan_deltas TO planning;
