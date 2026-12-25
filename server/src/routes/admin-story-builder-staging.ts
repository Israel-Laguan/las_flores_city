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
import { withPlanStagingLock } from '../services/PlanStagingLock.js';
import { getHarnessBlock } from '../services/StoryBuilderSolidifyFail.js';

export interface StagingOutcome {
  plan: ContentPlan;
  success: boolean;
  error?: string;
}

export type StagingRequestResult =
  | { error: { status: number; message: string } }
  | { error?: undefined; outcome: StagingOutcome };

// Claims, stages and finalizes a plan for /stage and /retry under the plan's lock.
export async function stageUnderLock(id: string, allowedStatuses: string[]): Promise<StagingRequestResult> {
  const result = await withPlanStagingLock<StagingRequestResult>(id, { wait: false }, async (client) => {
    // Not a fresh harness run: after a partial migration it would report the plan's own entities as duplicates.
    const harnessErrors = await getHarnessBlock(id);
    if (harnessErrors) {
      return {
        error: {
          status: 400,
          message: `The validation harness blocked this plan. Edit it, or run Approve & Solidify to check it again. Errors: ${harnessErrors.join('; ')}`,
        },
      };
    }

    const loaded = await loadPlanForStaging(id, allowedStatuses);
    if (loaded.error) return { error: loaded.error };

    const outcome = await runStagingPipeline(loaded.plan, id);
    const finalized = await client.query(
      `UPDATE planning.plans
       SET status = $1, plan_json = COALESCE($2::jsonb, plan_json), updated_at = NOW()
       WHERE id = $3 AND status = 'staging'`,
      [outcome.success ? 'staged' : 'failed', outcome.success ? JSON.stringify(outcome.plan) : null, id],
    );
    if (finalized.rowCount === 0) {
      return { error: { status: 409, message: 'Plan status changed while it was being staged — please re-fetch and retry' } };
    }
    return { outcome };
  });
  return result ?? { error: { status: 409, message: 'Another run is already working on this plan' } };
}

// Loads a plan by id, atomically claiming it by transitioning from an allowed
// status into `staging`. This prevents concurrent stage/retry/approve operations
// from racing and overwriting each other's lifecycle state.
// Call it holding the plan's staging lock: nobody else is staging then, so a plan
// still in `staging` was left there by an interrupted run and is claimable (M54).
async function loadPlanForStaging(
  id: string,
  allowedStatuses: string[],
): Promise<{ plan: ContentPlan; error?: { status: number; message: string } }> {
  const result = await queryOLTP<{ plan_json: any; status: string }>(
    `UPDATE planning.plans
     SET status = 'staging', updated_at = NOW()
     WHERE id = $1 AND (status = ANY($2::text[]) OR status = 'staging')
     RETURNING plan_json, status`,
    [id, allowedStatuses],
  );

  if (result.rows.length === 0) {
    const current = await queryOLTP<{ status: string }>(
      'SELECT status FROM planning.plans WHERE id = $1',
      [id],
    );
    const currentStatus = current.rows[0]?.status;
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
async function runStagingPipeline(plan: ContentPlan, id: string): Promise<StagingOutcome> {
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
