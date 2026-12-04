// SC-M4: scene-shaped intake (POST a proposal -> expanded PlanDeltas -> plan-time review -> stored plan).
// Thin Express mount over the framework-free handlers in api/planning; auth is the admin middleware.
import express, { type Response } from 'express';
import {
  createSceneIntakeHandler, getSceneIntakeHandler, listSceneIntakeHandler,
  type HandlerRequest, type HandlerResponse,
} from '@las-flores/api-planning';
import { PgPlanCanonLookup, PgPlanRepository } from '@las-flores/db';
import { authAndAdminMiddleware } from '../middleware/adminAuth.js';
import type { AuthRequest } from '../middleware/auth.js';

export function createSceneIntakeRouter(): express.Router {
  const plans = new PgPlanRepository();
  const lookup = new PgPlanCanonLookup();
  const handlers = {
    create: createSceneIntakeHandler({ plans, lookup }),
    get: getSceneIntakeHandler({ plans, lookup }),
    list: listSceneIntakeHandler({ plans }),
  };

  const mount = (h: (r: HandlerRequest) => Promise<HandlerResponse>): express.RequestHandler => async (req: AuthRequest, res: Response) => {
    try {
      const out = await h({
        actorId: req.userId as string, // authAndAdminMiddleware guarantees it
        params: req.params as Record<string, string>,
        query: req.query as Record<string, string>,
        body: req.body,
      });
      res.status(out.status).json(out.body);
    } catch (err) {
      console.error('[scene-intake] handler failed', err);
      res.status(500).json({ success: false, error: 'Internal server error', timestamp: new Date().toISOString() });
    }
  };

  const router = express.Router();
  router.use(authAndAdminMiddleware);
  router.post('/plans', mount(handlers.create));
  router.get('/plans', mount(handlers.list));
  router.get('/plans/:planId', mount(handlers.get));
  return router;
}
