// SC-M4: Postgres adapter for scene-intake plan storage (planning.plans + planning.plan_deltas, migrations 011/012,
// mirrored into the legacy DB by server migration 110). Uses the existing oltpPool (no new pool).
import { withOLTPTransaction, queryOLTP } from '@las-flores/infra';
import type { PlanDelta } from '@las-flores/api-contracts';
import type { PlanRepository, PlanSummary, StoredPlan, StoredPlanStatus } from '@las-flores/api-planning';
import type { QueryFn } from '../queryFn.js';

type Tx = <T>(fn: (q: QueryFn) => Promise<T>) => Promise<T>;

const defaultTx: Tx = (fn) => withOLTPTransaction((client) => fn(client.query.bind(client) as QueryFn));

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

export class PgPlanRepository implements PlanRepository {
  constructor(
    private readonly tx: Tx = defaultTx,
    private readonly query: QueryFn = queryOLTP as unknown as QueryFn,
  ) {}

  async createPlan(input: { title: string; description: string; status: StoredPlanStatus; createdBy?: string; deltas: PlanDelta[] }): Promise<{ planId: string }> {
    return this.tx(async (q) => {
      const { rows } = await q(
        'INSERT INTO planning.plans (title, description, status, created_by) VALUES ($1, $2, $3, $4) RETURNING id',
        [input.title, input.description, input.status, input.createdBy ?? null],
      );
      const planId = rows[0].id as string;
      if (input.deltas.length > 0) {
        // One round trip for all deltas (same unnest pattern as the sibling adapters).
        await q(
          `INSERT INTO planning.plan_deltas (plan_id, position, entity_type, entity_slug, op, payload, base_hash)
           SELECT $1, d.position, d.entity_type, d.entity_slug, d.op, d.payload, d.base_hash
           FROM unnest($2::int[], $3::text[], $4::text[], $5::text[], $6::jsonb[], $7::text[])
             AS d(position, entity_type, entity_slug, op, payload, base_hash)`,
          [
            planId,
            input.deltas.map((d) => d.position),
            input.deltas.map((d) => d.entity_type),
            input.deltas.map((d) => d.entity_slug),
            input.deltas.map((d) => d.op),
            input.deltas.map((d) => (d.payload === null ? null : JSON.stringify(d.payload))),
            input.deltas.map((d) => d.base_hash ?? null),
          ],
        );
      }
      return { planId };
    });
  }

  async getPlan(planId: string): Promise<StoredPlan | undefined> {
    const plan = await this.query('SELECT id, title, description, status, created_at FROM planning.plans WHERE id = $1', [planId]);
    if (!plan.rows[0]) return undefined;
    const deltas = await this.query(
      'SELECT position, entity_type, entity_slug, op, payload, base_hash FROM planning.plan_deltas WHERE plan_id = $1 ORDER BY position',
      [planId],
    );
    const p = plan.rows[0];
    return {
      planId: p.id,
      title: p.title,
      description: p.description,
      status: p.status,
      createdAt: iso(p.created_at),
      deltas: deltas.rows.map((r) => ({
        entity_type: r.entity_type,
        entity_slug: r.entity_slug,
        op: r.op,
        payload: r.payload,
        position: r.position,
        ...(r.base_hash ? { base_hash: r.base_hash } : {}),
      })),
    };
  }

  async listPlans(limit: number): Promise<PlanSummary[]> {
    const { rows } = await this.query('SELECT id, title, status, created_at FROM planning.plans ORDER BY created_at DESC LIMIT $1', [limit]);
    return rows.map((r) => ({ planId: r.id, title: r.title, status: r.status, createdAt: iso(r.created_at) }));
  }
}
