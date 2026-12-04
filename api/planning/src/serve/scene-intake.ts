// SC-M4: scene-shaped intake handlers. A proposal is expanded into ordered PlanDeltas, run through the plan-time
// review (Tier 1-3 + metagame/inventory/TB checks), and stored as a plan so the author can see the issues.
// No LLM here: the proposal is authored (by a person or an agent) and submitted as JSON.
import type { PlanDelta, SceneShapedProposal, ValidationIssue } from '@las-flores/api-contracts';
import { expandSceneShapedProposal } from '../intake/scene-shaped-intake.js';
import { reviewPlan, type PlanReviewReport } from '../validate/review-plan.js';
import type { PlanCanonLookup } from '../validate/tier2-ref-checker.js';
import { fail, ok, type HandlerRequest, type HandlerResponse } from './http.js';

export type StoredPlanStatus = 'draft' | 'proposed';

export interface StoredPlan {
  planId: string;
  title: string | null;
  description: string;
  status: string;
  createdAt: string;
  deltas: PlanDelta[];
}

export interface PlanSummary { planId: string; title: string | null; status: string; createdAt: string }

/** Persistence port; the Pg adapter lives in db/ (db/src/planning/PgPlanRepository.ts). */
export interface PlanRepository {
  createPlan(input: { title: string; description: string; status: StoredPlanStatus; createdBy: string; deltas: PlanDelta[] }): Promise<{ planId: string }>;
  getPlan(planId: string): Promise<StoredPlan | undefined>;
  listPlans(limit: number): Promise<PlanSummary[]>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LIST = 100;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isObjArray = (v: unknown) => v === undefined || (Array.isArray(v) && v.every(isObj));

/** Boundary check only: the review below owns content validation, this just guarantees the shape we expand. */
export function parseProposal(body: unknown): SceneShapedProposal | string {
  if (!isObj(body)) return 'body must be a JSON object';
  if (typeof body.title !== 'string' || body.title.trim() === '') return 'title must be a non-empty string';
  if (typeof body.description !== 'string') return 'description must be a string';
  if (!isObj(body.scene)) return 'scene must be an object';
  for (const k of ['dialogues', 'flags', 'overlays', 'facts'] as const) {
    if (!isObjArray(body[k])) return `${k} must be an array of objects`;
  }
  return body as unknown as SceneShapedProposal;
}

const summarize = (report: PlanReviewReport) => ({ ok: report.ok, counts: report.counts, issues: report.issues as ValidationIssue[] });

export const createSceneIntakeHandler = (deps: { plans: PlanRepository; lookup: PlanCanonLookup }) =>
  async (req: HandlerRequest): Promise<HandlerResponse> => {
    const proposal = parseProposal(req.body);
    if (typeof proposal === 'string') return fail(400, proposal);
    const deltas = expandSceneShapedProposal(proposal);
    const report = await reviewPlan({ deltas, facts: (proposal.facts ?? []) as never, checkEdgesAndReachability: true }, deps.lookup);
    // A plan with errors is still stored (as a draft) so the author can iterate on the reported issues.
    const status: StoredPlanStatus = report.ok ? 'proposed' : 'draft';
    const { planId } = await deps.plans.createPlan({ title: proposal.title, description: proposal.description, status, createdBy: req.actorId, deltas });
    return ok({ planId, status, deltas, review: summarize(report) }, 201);
  };

export const getSceneIntakeHandler = (deps: { plans: PlanRepository; lookup: PlanCanonLookup }) =>
  async (req: HandlerRequest): Promise<HandlerResponse> => {
    const planId = req.params?.planId;
    if (!planId || !UUID.test(planId)) return fail(400, 'invalid planId');
    const plan = await deps.plans.getPlan(planId);
    if (!plan) return fail(404, 'plan not found');
    // Re-review on read: canon may have changed since the plan was stored.
    const report = await reviewPlan({ checkEdgesAndReachability: true, deltas: plan.deltas, facts: plan.deltas.filter((d) => d.entity_type === 'fact' && d.op === 'ADD' && d.payload).map((d) => d.payload) as never }, deps.lookup);
    return ok({ ...plan, review: summarize(report) });
  };

export const listSceneIntakeHandler = (deps: { plans: PlanRepository }) =>
  async (req: HandlerRequest): Promise<HandlerResponse> => {
    const n = Number(req.query?.limit ?? 25);
    const limit = Number.isInteger(n) && n > 0 ? Math.min(n, MAX_LIST) : 25;
    return ok({ plans: await deps.plans.listPlans(limit) });
  };
