// CLI plan amend — the other half of the fail-open intake loop.
//
// Intake never blocks on an ambiguous reference: it attaches an advisory note (a
// `CritiqueAnnotation` scoped 'intake') and lets the plan through. This command
// replies to one or more of those notes on the SAME plan, so the correction is
// incorporated in place instead of forcing a re-submission from scratch.
//
// Per note: propose against the plan scoped to that annotation, then apply the
// resulting deltas (ChatService marks the annotation 'addressed' once something
// actually lands). Because `applyDelta` MERGEs on (nodeType, nodeId, planId), a
// follow-up delta for the same key overwrites the flagged one — no separate
// "replace" mechanism is needed.
//
// Like `plan:intake`, this stops at `proposed`: it never stages, migrates,
// publishes, approves, or solidifies.
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseAmendArgs,
  resolveActor,
  reviewUrl,
  type AmendCliOptions,
} from '../src/planIntakeCore.js';
import type { IntakeDiagnostic } from '@las-flores/shared';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../..');

dotenv.config({ path: path.join(REPO_ROOT, '.env') });
dotenv.config();

/** Render one note as a directly runnable next step (see run_plan_intake.ts). */
function printNote(note: {
  nodeType: string;
  nodeId: string;
  field?: string;
  raw: string;
  status: string;
  suggestion?: string;
  candidates: Array<{ name: string; confidence: number }>;
  annotationId?: string;
}, planId: string): void {
  const where = note.field ? ` (${note.field})` : '';
  const candidates = note.candidates.length > 0
    ? ` — ${note.candidates.map((c) => `${c.name} (${c.confidence.toFixed(2)})`).join(' or ')}`
    : '';
  const suggestion = note.suggestion ? ` ${note.suggestion}` : '';
  console.error(`[note] ${note.nodeType}:${note.nodeId}${where} "${note.raw}" is ${note.status}${candidates}.${suggestion}`);
  if (note.annotationId) {
    console.error(`  → npm run plan:amend --workspace=server -- ${planId} --annotation ${note.annotationId}:"<your comment>"`);
  }
}

/** Run the unscoped free-form instruction path and render its result to stdout/stderr. */
async function runInstruction(
  graphIntakeService: typeof import('../src/services/GraphIntakeService.js')['graphIntakeService'],
  options: AmendCliOptions,
  actor: { id: string; email: string; role: string },
): Promise<void> {
  const result = await graphIntakeService.amendPlanWithInstruction(
    options.planId,
    options.instruction!,
    actor.id,
    options.adminUrl,
  );

  console.log(JSON.stringify({
    planId: result.planId,
    status: result.status,
    actor: { id: actor.id, email: actor.email, role: actor.role },
    instruction: result.instruction,
    appliedCount: result.appliedCount,
    droppedCount: result.droppedCount,
    reply: result.reply,
    deltaCount: result.deltaCount,
    edgeCount: result.edgeCount,
    deltas: result.deltas,
    edges: result.edges,
    notes: result.notes,
    reviewUrl: reviewUrl(
      result.reviewUrl ?? options.adminUrl ?? process.env.ADMIN_URL ?? 'http://localhost:3002',
      result.planId,
    ),
    next: result.next,
  }, null, 2));

  for (const note of result.notes) printNote(note, result.planId);
}

async function main(): Promise<void> {
  const options: AmendCliOptions = parseAmendArgs(process.argv);

  const infra = await import('@las-flores/infra');
  const { graphIntakeService } = await import('../src/services/GraphIntakeService.js');
  const { chatService } = await import('../src/services/ChatService.js');
  const { closeNeo4j } = await import('../src/services/Neo4jClient.js');

  try {
    const actor = await resolveActor(infra.queryOLTP, options);

    const planRow = await infra.queryOLTP<{ id: string; status: string; description: string | null }>(
      `SELECT id, status, description FROM planning.plans WHERE id = $1`,
      [options.planId],
    );
    if (planRow.rows.length === 0) {
      throw new Error(`Plan ${options.planId} not found`);
    }

    // Unscoped, free-form instruction path (Part 2, numeral 1): a directive
    // against the whole plan with no annotation anchor. Re-enters the
    // propose→apply loop targeting the existing planId; the LLM sees the plan's
    // current deltas so a remake can reuse a plan-local nodeId and MERGE in place.
    if (options.instruction) {
      await runInstruction(graphIntakeService, options, actor);
      return;
    }

    // Scoped annotation-reply path (M50d: parity with amendPlanWithInstruction —
    // pass existing deltas so the model/mock sees current plan content, and
    // re-run semantic checks so notes don't go blank after a reply).
    const applied: Array<{
      annotationId: string;
      comment: string;
      appliedCount: number;
      droppedCount: number;
      reply: string;
      error?: string;
    }> = [];
    const amendmentDiagnostics: IntakeDiagnostic[] = [];

    for (const { annotationId, comment } of options.annotations) {
      // One amendment failing must not abandon the others — each note is an
      // independent correction, and the plan survives either way.
      try {
        // M50d parity: fetch current deltas so propose (mock remake logic and
        // real-LLM "Current plan deltas" block) sees the plan being amended —
        // same 5th arg amendPlanWithInstruction passes. Refreshed per note so
        // a multi-annotation run sees earlier replies in the same invocation.
        const existing = await graphIntakeService.getPlanDeltas(options.planId);
        const proposal = await chatService.propose(
          options.planId,
          [{ role: 'user', content: comment }],
          undefined,
          annotationId,
          existing.deltas,
        );
        const result = await chatService.applyDeltas(
          options.planId,
          proposal.deltas,
          proposal.deltaEdges,
          annotationId,
        );
        applied.push({
          annotationId,
          comment,
          appliedCount: result.appliedCount,
          droppedCount: result.diagnostics.length,
          reply: proposal.reply,
        });
        // Carry every unresolved dropped delta/edge into the refreshed note set so
        // a partially-applied amendment still surfaces a replacement intake note.
        amendmentDiagnostics.push(...result.diagnostics);
      } catch (err) {
        applied.push({
          annotationId,
          comment,
          appliedCount: 0,
          droppedCount: 0,
          reply: '',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Re-triage from the refreshed graph so the printed notes reflect reality —
    // including a FRESH note if an amendment only partially resolved the ambiguity.
    // M50d parity: recompute semantic-concern notes (duplicate/ungrounded/mock)
    // like createPlanFromDescription and amendPlanWithInstruction do — otherwise
    // the concern surface goes blank exactly when a human replies to a note.
    const graph = await graphIntakeService.getPlanDeltas(options.planId);
    const semanticNotes = await graphIntakeService.semanticNotesForPlan(
      planRow.rows[0].description ?? '',
      graph.deltas,
    );
    const notes = await graphIntakeService.triageAndAnnotate(options.planId, graph.deltas, amendmentDiagnostics, semanticNotes);

    console.log(JSON.stringify({
      planId: options.planId,
      status: planRow.rows[0].status,
      actor: { id: actor.id, email: actor.email, role: actor.role },
      amendments: applied,
      deltaCount: graph.deltas.length,
      edgeCount: graph.edges.length,
      deltas: graph.deltas,
      edges: graph.edges,
      notes,
      reviewUrl: reviewUrl(
        options.adminUrl ?? process.env.ADMIN_URL ?? 'http://localhost:3002',
        options.planId,
      ),
      next: notes.length > 0
        ? 'Some references are still unresolved — reply to the remaining notes below.'
        : 'All intake notes are resolved. Review the plan before invoking approval/solidify; no content files or canonical rows were changed.',
    }, null, 2));

    for (const note of notes) printNote(note, options.planId);

    const failures = applied.filter((a) => a.error);
    if (failures.length > 0) {
      for (const f of failures) {
        console.error(`[plan:amend] annotation ${f.annotationId} failed: ${f.error}`);
      }
      process.exitCode = 1;
    }
  } finally {
    await closeNeo4j();
    await infra.closeConnections();
  }
}

main().catch((error: unknown) => {
  console.error(`[plan:amend] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
