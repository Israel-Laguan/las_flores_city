import { isDeepStrictEqual } from 'node:util';
import { queryOLTP } from '@las-flores/infra';
import { ContentPlanSchema, type ContentPlan } from '@las-flores/shared';
import { withAuthorOwnership } from './PlanRebuild.js';

export interface StoredPlan {
  status: string;
  plan_json: unknown;
  updated_at: string;
}

export type SavePlanResult =
  | { error: { status: number; message: string } }
  | { error?: undefined; plan: ContentPlan; status: string; revision: string };

// Statuses a client may request when saving, by current DB status (M54). Every
// other status is owned by its route: reject, stage, retry, migrate, solidify.
const CLIENT_TRANSITIONS: Record<string, readonly string[]> = {
  draft: ['draft', 'proposed'],
  proposed: ['proposed', 'approved'],
  approved: ['approved'],
};
const IN_PROGRESS_STATUSES = ['pending', 'staging', 'migrating', 'verifying'];
const UNREVIEWED_STATUSES = ['draft', 'proposed', 'rejected'];

/** Whether two plan snapshots differ in anything but the denormalized status. */
function planContentChanged(stored: unknown, next: ContentPlan): boolean {
  const parsed = ContentPlanSchema.safeParse(stored);
  return !parsed.success || !isDeepStrictEqual({ ...parsed.data, status: null }, { ...next, status: null });
}

/** Loads what `savePlan` compares against, or undefined when the plan is missing. */
export async function loadStoredPlan(id: string): Promise<StoredPlan | undefined> {
  const result = await queryOLTP<StoredPlan>(
    'SELECT status, plan_json, updated_at::text AS updated_at FROM planning.plans WHERE id = $1',
    [id],
  );
  return result.rows[0];
}

/**
 * Saves a client's plan snapshot. Every route that stores plan content sent by a
 * client must go through here, or an approved plan could be edited unreviewed.
 */
export async function savePlan(
  id: string,
  stored: StoredPlan,
  plan: ContentPlan,
  { status, revision }: { status?: string | null; revision?: string | null } = {},
): Promise<SavePlanResult> {
  const conflict = (message: string): SavePlanResult => ({ error: { status: 409, message } });

  // The caller's snapshot must be the current one: without this, approving a
  // page that is out of date would overwrite a newer edit and approve the old one.
  if (revision != null && revision !== stored.updated_at) {
    return conflict('Plan changed since it was loaded — please re-fetch and retry');
  }
  // A run is reading this content; an interrupted one would later stage the edit unreviewed.
  if (IN_PROGRESS_STATUSES.includes(stored.status)) {
    return conflict(`Plan cannot be edited while it is '${stored.status}'`);
  }
  if (status != null && !CLIENT_TRANSITIONS[stored.status]?.includes(status)) {
    return conflict(`Invalid status transition: '${stored.status}' → '${status}'`);
  }

  // Changed content needs a new approval before it can be staged or retried.
  let finalStatus: string = status ?? stored.status;
  if (!UNREVIEWED_STATUSES.includes(stored.status) && planContentChanged(stored.plan_json, plan)) {
    finalStatus = 'proposed';
  }
  const saved = { ...withAuthorOwnership(plan), status: finalStatus as ContentPlan['status'] };

  // The guards make this a no-op (409) if the row moved since `stored` was read: a
  // rejection, another save, or a run. A running solidify job passes through
  // `staged` and `migrated`, so it blocks edits too.
  // A new status means new content or a new approval: the old report no longer applies.
  const result = await queryOLTP<{ revision: string }>(
    `UPDATE planning.plans
     SET plan_json = $1, description = $2, status = $3, updated_at = NOW(),
         verification_report = CASE WHEN status = $3 THEN verification_report END
     WHERE id = $4
       AND status = $5
       AND status <> 'rejected'
       AND updated_at::text = $6
       AND NOT EXISTS (
         SELECT 1 FROM planning.job_runs
          WHERE plan_id = $4 AND job_type = 'solidify' AND status = 'running'
       )
     RETURNING updated_at::text AS revision`,
    [saved, saved.description, finalStatus, id, stored.status, stored.updated_at],
  );
  if (result.rows.length === 0) {
    return conflict('Plan state changed concurrently — please re-fetch and retry');
  }
  return { plan: saved, status: finalStatus, revision: result.rows[0].revision };
}
