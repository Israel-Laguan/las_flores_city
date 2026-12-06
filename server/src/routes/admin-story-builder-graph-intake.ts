/* eslint-disable max-lines-per-function */
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AuthRequest } from '../middleware/auth.js';
import { ChatMessageSchema, type ChatMessage } from '@las-flores/shared';
import { graphIntakeService, GraphIntakeDisabledError, GraphIntakeValidationError } from '../services/GraphIntakeService.js';
import { isNeo4jEnabled } from '../services/Neo4jClient.js';
import { emitAdminEvent } from '../services/AdminEventEmitter.js';
import { queryOLTP } from '@las-flores/infra';

export const adminStoryBuilderGraphIntakeRouter = express.Router();

/** M47 stress-test: resolve the fixtures directory (env override first). */
function resolveFixturePath(fixtureId: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(fixtureId)) {
    throw new GraphIntakeValidationError('fixture id must match [a-zA-Z0-9_-]+');
  }
  const candidates = [
    process.env.INTAKE_STRESS_FIXTURES_DIR,
    path.resolve(process.cwd(), 'tests/intake-stress/fixtures'),
    path.resolve(process.cwd(), 'server/tests/intake-stress/fixtures'),
  ].filter((p): p is string => typeof p === 'string' && p.length > 0);
  return path.join(candidates[0], `${fixtureId}.json`);
}

// POST /admin/story-builder/plans/graph-intake — Create a new graph-based plan from a description
adminStoryBuilderGraphIntakeRouter.post('/plans/graph-intake', async (req: AuthRequest, res) => {
  try {
    // Check if Neo4j is enabled first (fast fail)
    if (!isNeo4jEnabled()) {
      res.status(409).json({
        success: false,
        error: 'Neo4j authoring graph is disabled — cannot create graph-based plan. Enable NEO4J_ENABLED first.',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const { description, messages } = req.body ?? {};

    // M47 stress-test replay: `?fixture=<id>` (or X-Test-Fixture header) bypasses
    // the LLM and injects a committed GraphDelta[] fixture. Never active in
    // production.
    const fixtureId = (req.query.fixture as string | undefined) ?? req.header('X-Test-Fixture');
    if (fixtureId !== undefined) {
      if (process.env.NODE_ENV === 'production') {
        res.status(403).json({
          success: false,
          error: 'Fixture injection is not available in production',
          timestamp: new Date().toISOString(),
        });
        return;
      }
      const startedAt = Date.now();
      let raw: string;
      try {
        raw = await fs.readFile(resolveFixturePath(fixtureId), 'utf-8');
      } catch {
        res.status(404).json({
          success: false,
          error: `Fixture not found: ${fixtureId}`,
          timestamp: new Date().toISOString(),
        });
        return;
      }
      let fixture: any;
      try {
        fixture = JSON.parse(raw);
      } catch (err: any) {
        res.status(400).json({ success: false, error: `Invalid fixture JSON: ${err.message}`, timestamp: new Date().toISOString() });
        return;
      }
      const result = await graphIntakeService.createPlanFromInjectedDeltas(
        typeof description === 'string' && description.trim().length > 0
          ? description
          : String(fixture.description ?? `[M47 fixture] ${fixtureId}`),
        Array.isArray(fixture.deltas) ? fixture.deltas : [],
        Array.isArray(fixture.edges) ? fixture.edges : [],
        req.userId,
      );
      res.json({
        success: true,
        data: { ...result, injectionMs: Date.now() - startedAt, fixture: fixtureId },
        timestamp: new Date().toISOString(),
      });
      return;
    }

    if (!description || typeof description !== 'string' || description.trim().length === 0) {
      res.status(400).json({
        success: false,
        error: 'Description is required and must be a non-empty string',
        timestamp: new Date().toISOString(),
      });
      return;
    }

        // Validate messages if provided. A supplied non-array is a 400; each entry
    // must satisfy ChatMessageSchema (role ∈ user|assistant, content min 1).
    let validatedMessages: ChatMessage[] = [];
    if (messages !== undefined && messages !== null) {
      if (!Array.isArray(messages)) {
        res.status(400).json({
          success: false,
          error: 'messages must be an array when provided',
          timestamp: new Date().toISOString(),
        });
        return;
      }
      for (let i = 0; i < messages.length; i++) {
        const parsed = ChatMessageSchema.safeParse(messages[i]);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: `messages[${i}]: ${parsed.error.issues.map((x) => x.message).join('; ')}`,
            timestamp: new Date().toISOString(),
          });
          return;
        }
        validatedMessages.push(parsed.data);
      }
    }

    const result = await graphIntakeService.createPlanFromDescription(
      description,
      validatedMessages,
      req.userId,
    );

    res.json({
      success: true,
      data: result,
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    if (error instanceof GraphIntakeDisabledError) {
      res.status(409).json({
        success: false,
        error: error.message,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    if (error instanceof GraphIntakeValidationError) {
      res.status(400).json({
        success: false,
        error: error.message,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    console.error('[story-builder] POST /plans/graph-intake error:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to create graph-based plan',
      timestamp: new Date().toISOString(),
    });
  }
});

// GET /admin/story-builder/plans/:id/graph-deltas — Get deltas+edges for a graph-based plan
adminStoryBuilderGraphIntakeRouter.get('/plans/:id/graph-deltas', async (req: AuthRequest, res) => {
  try {
    const { id } = req.params as Record<string, string>;

    if (!id) {
      res.status(400).json({
        success: false,
        error: 'Plan ID is required',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const { deltas, edges } = await graphIntakeService.getPlanDeltas(id);
    // Persisted provenance: a graph-authored plan that was rejected has its
    // deltas pruned by rejectPlan, so `deltas.length > 0` would regress to
    // false and the client would treat it as a legacy plan. Check durable
    // provenance that survives delta pruning (planning.admin_events source or intake
    // annotations) so the flag never flips after lifecycle actions.
    let isProvenanceGraph = false;
    try {
      const prov = await queryOLTP<{ one: number }>(
        `SELECT 1 AS one
         FROM planning.admin_events
         WHERE plan_id = $1
           AND event_type IN ('plan_created', 'plan_intake')
           AND (event_type = 'plan_intake' OR event_data->>'source' = 'graph-intake')
         UNION ALL
         SELECT 1 AS one
         FROM planning.critique_annotations
         WHERE plan_id = $1 AND scope = 'intake'
         LIMIT 1`,
        [id],
      );
      isProvenanceGraph = prov.rows.length > 0;
    } catch {
      // Provenance check is best-effort; on DB error fall back to delta
      // presence so a transient failure does not misclassify a plan.
    }
    const graphAuthored = deltas.length > 0 || edges.length > 0 || isProvenanceGraph;

    res.json({
      success: true,
      data: { planId: id, deltas, edges, graphAuthored },
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error('[story-builder] GET /plans/:id/graph-deltas error:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch graph deltas',
      timestamp: new Date().toISOString(),
    });
  }
});

// GET /admin/story-builder/plans/:id/graph-plan — Synthesize a legacy
// ContentPlan from a graph-based plan's deltas+edges so the existing
// (preview/approve/stage/migrate) StoryBuilder steps can consume it. This is
// the compatibility seam for clients that still drive the plan_json review
// UI after M32 moved authoring to the graph.
adminStoryBuilderGraphIntakeRouter.get('/plans/:id/graph-plan', async (req: AuthRequest, res) => {
  try {
    const { id } = req.params as Record<string, string>;

    if (!id) {
      res.status(400).json({
        success: false,
        error: 'Plan ID is required',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    if (!isNeo4jEnabled()) {
      res.status(409).json({ success: false, error: 'Neo4j authoring graph is disabled — cannot synthesize a plan from graph deltas. Enable NEO4J_ENABLED first.', timestamp: new Date().toISOString() });
      return;
    }

    const plan = await graphIntakeService.synthesizeLegacyPlan(id);

    if (!plan) {
      res.status(404).json({
        success: false,
        error: 'Plan not found',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    res.json({
      success: true,
      data: { plan },
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    if (error instanceof GraphIntakeValidationError) {
      res.status(400).json({ success: false, error: error.message, timestamp: new Date().toISOString() });
      return;
    }
    console.error('[story-builder] GET /plans/:id/graph-plan error:', error);
    res.status(500).json({
      success: false,
      error: error?.message || 'Failed to synthesize plan from graph deltas',
      timestamp: new Date().toISOString(),
    });
  }
});

// DELETE /admin/story-builder/plans/:id/graph-intake — Discard a graph-based plan and its deltas
adminStoryBuilderGraphIntakeRouter.delete('/plans/:id/graph-intake', async (req: AuthRequest, res) => {
  try {
    const { id } = req.params as Record<string, string>;

    if (!id) {
      res.status(400).json({
        success: false,
        error: 'Plan ID is required',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    // When Neo4j is disabled, discardPlan is a no-op — returning 200 would
    // falsely claim the plan was discarded while its row and deltas remain
    // intact. Fail closed with 409 unless the graph is available to discard.
    if (!isNeo4jEnabled()) {
      res.status(409).json({
        success: false,
        error: 'Neo4j authoring graph is disabled — cannot discard graph-based plan. Enable NEO4J_ENABLED first.',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    await graphIntakeService.discardPlan(id);

    res.json({
      success: true,
      data: { planId: id, message: 'Plan and its deltas discarded' },
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error('[story-builder] DELETE /plans/:id/graph-intake error:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to discard plan',
      timestamp: new Date().toISOString(),
    });
  }
});

// POST /admin/story-builder/plans/intake — M51/M52: Generalized HTTP intake
// Mirrors graph-intake but with proper actor attribution and event emission.
// Accepts { description: string, messages?: ChatMessage[] }.
adminStoryBuilderGraphIntakeRouter.post('/plans/intake', async (req: AuthRequest, res) => {
  try {
    if (!isNeo4jEnabled()) {
      res.status(409).json({
        success: false,
        error: 'Neo4j authoring graph is disabled — cannot create graph-based plan. Enable NEO4J_ENABLED first.',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const { description, messages } = req.body ?? {};

    if (!description || typeof description !== 'string' || description.trim().length === 0) {
      res.status(400).json({
        success: false,
        error: 'Description is required and must be a non-empty string',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    let validatedMessages: ChatMessage[] = [];
    if (messages !== undefined && messages !== null) {
      if (!Array.isArray(messages)) {
        res.status(400).json({
          success: false,
          error: 'messages must be an array when provided',
          timestamp: new Date().toISOString(),
        });
        return;
      }
      for (let i = 0; i < messages.length; i++) {
        const parsed = ChatMessageSchema.safeParse(messages[i]);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: `messages[${i}]: ${parsed.error.issues.map((x) => x.message).join('; ')}`,
            timestamp: new Date().toISOString(),
          });
          return;
        }
        validatedMessages.push(parsed.data);
      }
    }

    const result = await graphIntakeService.createPlanFromDescription(
      description,
      validatedMessages,
      req.userId,
    );

    await emitAdminEvent('plan_intake', { deltaCount: result.deltaCount, edgeCount: result.edgeCount, source: 'graph-intake' }, result.planId, req.userId);

    res.json({
      success: true,
      data: result,
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    if (error instanceof GraphIntakeDisabledError) {
      res.status(409).json({
        success: false,
        error: error.message,
        timestamp: new Date().toISOString(),
      });
      return;
    }
    if (error instanceof GraphIntakeValidationError) {
      res.status(400).json({
        success: false,
        error: error.message,
        timestamp: new Date().toISOString(),
      });
      return;
    }
    console.error('[story-builder] POST /plans/intake error:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to create plan via intake',
      timestamp: new Date().toISOString(),
    });
  }
});
