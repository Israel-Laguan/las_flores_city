import { queryOLTP } from '@las-flores/infra';
import { stagePlan } from '../services/StoryBuilderOrchestrator.js';
import {
  generateLocalDrafts,
  listLocalAssets,
  resolveEntityRootDir,
  writeAssetPathsToYaml,
  autoSelectDefaultDrafts,
} from '../services/LocalDraftService.js';
import { markDrafted, markChosen } from '../services/AssetNeedsService.js';
import { ContentPlanSchema, type ContentPlan } from '@las-flores/shared';
import { resolveContentDir } from '../services/StoryBuilderLore.js';
import { graphIntakeService } from '../services/GraphIntakeService.js';
import { isNeo4jEnabled } from '../services/Neo4jClient.js';

export interface StagingOutcome {
  plan: ContentPlan;
  success: boolean;
  error?: string;
}

// shortcut: liveness is `updated_at` (refreshed every minute while staging runs), so an
// interrupted run waits this long; hold an advisory lock if that is ever too slow.
const STAGING_GRACE_MINUTES = 10;
const HEARTBEAT_MS = 60_000;

// Loads a plan by id, atomically claiming it by transitioning from an allowed
// status into `staging`. This prevents concurrent stage/retry/approve operations
// from racing and overwriting each other's lifecycle state.
// A plan left in `staging` by an interrupted run is claimable too (M54), once it
// is past the grace period and no running solidify job owns it. A leftover
// `resumable` row is not an owner: nothing resumes it once its plan has failed.
export async function loadPlanForStaging(
  id: string,
  allowedStatuses: string[],
): Promise<{ plan: ContentPlan; error?: { status: number; message: string } }> {
  const result = await queryOLTP<{ plan_json: any; status: string }>(
    `UPDATE planning.plans
     SET status = 'staging', updated_at = NOW()
     WHERE id = $1 AND (
       status = ANY($2::text[])
       OR (
         status = 'staging'
         AND updated_at < NOW() - make_interval(mins => $3)
         AND NOT EXISTS (
           SELECT 1 FROM planning.job_runs
            WHERE plan_id = $1 AND job_type = 'solidify' AND status = 'running'
         )
       )
     )
     RETURNING plan_json, status`,
    [id, allowedStatuses, STAGING_GRACE_MINUTES],
  );

  if (result.rows.length === 0) {
    const current = await queryOLTP<{ status: string }>(
      'SELECT status FROM planning.plans WHERE id = $1',
      [id],
    );
    const currentStatus = current.rows[0]?.status;
    if (currentStatus === 'staging') {
      return {
        plan: null as any,
        error: {
          status: 409,
          message: `Staging is already in progress. An interrupted run can be retried ${STAGING_GRACE_MINUTES} minutes after its last activity.`,
        },
      };
    }
    return {
      plan: null as any,
      error: {
        status: currentStatus ? 400 : 404,
        message: currentStatus
          ? `Plan must be ${allowedStatuses.join(' or ')} before staging. Current status: ${currentStatus}`
          : 'Plan not found',
      },
    };
  }

  try {
    return { plan: ContentPlanSchema.parse(result.rows[0].plan_json) };
  } catch {
    // Graph-authored plans persist an empty plan_json until export; synthesize
    // a legacy ContentPlan from the graph deltas so staging can proceed.
    if (isNeo4jEnabled()) {
      try {
        const synthesized = await graphIntakeService.synthesizeLegacyPlan(id);
        // Only graph-authored plans carry real deltas, so gate on items.length > 0.
        // synthesizeLegacyPlan returns a non-null plan even with no deltas, and an
        // empty-items plan would silently proceed to staging instead of surfacing
        // the genuine 'Stored plan failed schema validation' error for a corrupt
        // legacy plan_json.
        if (synthesized && synthesized.items.length > 0) return { plan: synthesized };
      } catch {
        /* fall through to the validation error below */
      }
    }
    // Release the claim, or the plan would sit in `staging` with nothing running.
    await queryOLTP(
      `UPDATE planning.plans SET status = 'failed', updated_at = NOW() WHERE id = $1 AND status = 'staging'`,
      [id],
    );
    return { plan: null as any, error: { status: 400, message: 'Stored plan failed schema validation' } };
  }
}

// Runs staging and the non-fatal local auto-draft generation, persisting
// results back to the database.
export async function runStagingPipeline(plan: ContentPlan, id: string): Promise<StagingOutcome> {
  // One item's image retries can outlast the grace period, so keep the claim alive.
  const heartbeat = setInterval(() => {
    queryOLTP(`UPDATE planning.plans SET updated_at = NOW() WHERE id = $1 AND status = 'staging'`, [id])
      .catch((err: any) => console.warn(`[story-builder] Staging heartbeat failed: ${err.message}`));
  }, HEARTBEAT_MS);
  try {
    return await stageAndDraft(plan, id);
  } finally {
    clearInterval(heartbeat);
  }
}

async function stageAndDraft(plan: ContentPlan, id: string): Promise<StagingOutcome> {
  const stagingResult = await stagePlan(plan, id);

  if (!stagingResult.success) {
    return { plan, success: false, error: stagingResult.error };
  }

  try {
    await queryOLTP('UPDATE planning.plans SET plan_json = $1, updated_at = NOW() WHERE id = $2', [plan, id]);
  } catch (err: any) {
    // The files are on disk and stamped: report a failure so /retry can reconcile them.
    return { plan, success: false, error: `Failed to save staged plan: ${err.message}` };
  }

  const contentDir = resolveContentDir();
  try {
    for (const item of plan.items) {
      const pendingNeeds = item.assetNeeds.filter((n) => n.status === 'pending');
      if (pendingNeeds.length === 0) continue;

      const entityRoot = resolveEntityRootDir(item, contentDir);
      await generateLocalDrafts(item, entityRoot, 1);

      const assets = await listLocalAssets(entityRoot);
      if (assets.length > 0) {
        const firstDraft = assets[0].filename;
        for (const need of pendingNeeds) {
          markDrafted(need);
        }
        if (!(item.fields as any).asset_paths) (item.fields as any).asset_paths = {};
        for (const need of pendingNeeds) {
          const assetFieldName = need.targetField.split('.').pop()!;
          (item.fields as any).asset_paths[assetFieldName] = firstDraft;
          markChosen(need);
        }
        await writeAssetPathsToYaml(item, entityRoot, contentDir);
      }
    }
    await autoSelectDefaultDrafts(plan, contentDir);

    await queryOLTP('UPDATE planning.plans SET plan_json = $1, updated_at = NOW() WHERE id = $2', [plan, id]);
  } catch (err: any) {
    console.warn(`[story-builder] Auto-draft generation failed (non-fatal): ${err.message}`);
  }

  return { plan, success: true };
}
