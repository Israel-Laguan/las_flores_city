import { queryOLTP } from '@las-flores/infra';

/**
 * Wait until an approved plan's background run has ended. A `verified` status is not the end:
 * the graph commit and the final events follow it, and would race a test's cleanup.
 */
export async function waitForSolidifyEnd(planId: string, timeoutMs = 45000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await queryOLTP(
      `SELECT 1 FROM planning.admin_events WHERE plan_id = $1 AND event_type IN ('plan_solidified', 'plan_failed')`,
      [planId],
    );
    if (rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Plan ${planId} was still solidifying after ${timeoutMs} ms`);
}
