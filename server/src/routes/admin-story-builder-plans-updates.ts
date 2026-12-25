import express from 'express';
import type { AuthRequest } from '../middleware/auth.js';
import { ContentPlanSchema, type ContentPlan } from '@las-flores/shared';
import { loadStoredPlan, savePlan } from '../services/PlanSaveService.js';
import { isNeo4jEnabled } from '../services/Neo4jClient.js';
import { getDeltasForPlan } from '../services/GraphDeltaService.js';
import { GraphIntakeService, GraphIntakeValidationError } from '../services/GraphIntakeService.js';

export const adminStoryBuilderPlansUpdatesRouter = express.Router();

// PUT /admin/story-builder/plans/:id — Update plan
adminStoryBuilderPlansUpdatesRouter.put('/plans/:id', async (req: AuthRequest, res) => {
  try {
    const id = req.params.id as string;
    const { plan: rawPlan, status, revision } = req.body;

    if (!rawPlan) {
      res.status(400).json({ success: false, error: 'plan is required', timestamp: new Date().toISOString() });
      return;
    }

    // Read the current plan early: rejection needs its status, and the save is
    // guarded by its status and revision.
    const stored = await loadStoredPlan(id);
    if (!stored) {
      res.status(404).json({ success: false, error: 'Plan not found', timestamp: new Date().toISOString() });
      return;
    }

    // Rejection must go through the lifecycle action so graph deltas and intake
    // annotations are cleaned up and a rejection audit event is emitted. This
    // is handled BEFORE the graph-authoring edit guard so that graph-authored
    // plans can also be rejected through this route — otherwise they would
    // receive a 400 from the guard below before rejection is processed.
    if (status === 'rejected' && stored.status !== 'rejected') {
      const graphIntakeService = new GraphIntakeService();
      try {
        await graphIntakeService.rejectPlan(id);
      } catch (err: any) {
        if (err instanceof GraphIntakeValidationError) {
          // Lifecycle validation errors are expected client errors, not server faults.
          // A missing plan is a 404; conflicts (already rejected, non-rejectable
          // status) are 409 so the admin UI can show a meaningful message.
          if (/Plan not found/i.test(err.message)) {
            res.status(404).json({ success: false, error: err.message, timestamp: new Date().toISOString() });
            return;
          }
          res.status(409).json({ success: false, error: err.message, timestamp: new Date().toISOString() });
          return;
        }
        throw err;
      }
      return res.json({
        success: true,
        data: { planId: id, status: 'rejected' },
        timestamp: new Date().toISOString(),
      });
    }

    // Graph-authored plans must be edited through the canvas. Legacy plans may
    // still be edited directly when graph authoring is disabled.
    if (isNeo4jEnabled()) {
      let deltas;
      try {
        deltas = await getDeltasForPlan(id);
      } catch (err) {
        console.warn('[story-builder] delta lookup failed for plan', id, (err as Error).message);
        res.status(503).json({ success: false, error: 'graph authoring service unavailable', timestamp: new Date().toISOString() });
        return;
      }
      if (deltas.length > 0) {
        res.status(400).json({ success: false, error: 'plan authored via graph deltas; edit through the graph canvas, not plan_json', timestamp: new Date().toISOString() });
        return;
      }
    }

    let validatedPlan: ContentPlan;
    try {
      validatedPlan = ContentPlanSchema.parse(rawPlan);
    } catch {
      res.status(400).json({ success: false, error: 'Invalid plan: schema validation failed', timestamp: new Date().toISOString() });
      return;
    }

    const saved = await savePlan(id, stored, validatedPlan, { status, revision });
    if (saved.error) {
      res.status(saved.error.status).json({ success: false, error: saved.error.message, timestamp: new Date().toISOString() });
      return;
    }

    res.json({
      success: true,
      data: { planId: id, plan: saved.plan, status: saved.status, revision: saved.revision },
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error('[story-builder] PUT /plans/:id error:', error);
    res.status(500).json({ success: false, error: 'Failed to update plan', timestamp: new Date().toISOString() });
  }
});

// DELETE /admin/story-builder/plans/:id — Delete a plan (lifecycle-validated)
adminStoryBuilderPlansUpdatesRouter.delete('/plans/:id', async (req: AuthRequest, res) => {
  try {
    const id = req.params.id as string;
    const svc = new GraphIntakeService();
    try {
      const result = await svc.deletePlan(id, (req as AuthRequest).userId || undefined);
      res.json({
        success: true,
        data: { deleted: true, graphDeltasCleaned: result.deltaPruned, status: result.status },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      if (err instanceof GraphIntakeValidationError) {
        if (/Plan not found/i.test(err.message)) {
          res.status(404).json({ success: false, error: err.message, timestamp: new Date().toISOString() });
          return;
        }
        res.status(409).json({ success: false, error: err.message, timestamp: new Date().toISOString() });
        return;
      }
      throw err;
    }
  } catch (error: any) {
    console.error('[story-builder] DELETE /plans/:id error:', error);
    res.status(500).json({ success: false, error: 'Failed to delete plan', timestamp: new Date().toISOString() });
  }
});