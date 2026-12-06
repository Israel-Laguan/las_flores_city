import { useCallback, useEffect, useRef, useState } from 'react';
import { adminFetch } from '@/lib/client-api';

export interface ReviewIssue { code: string; path?: string; message: string; severity: 'error' | 'warning' | 'hint' }
export interface IntakeReview { ok: boolean; counts: { error: number; warning: number; hint: number }; issues: ReviewIssue[] }
export interface IntakeResult { planId: string; status: string; deltas: Array<{ entity_type: string; entity_slug: string; op: string }>; review: IntakeReview }
export interface PlanSummary { planId: string; title: string | null; status: string; createdAt: string }

interface Envelope<T> { success: boolean; data?: T; error?: string }

/** adminFetch throws on non-2xx; the route's `{ success: false, error }` body rides on `error.payload`. */
const serverMessage = (e: unknown, fallback: string): string =>
  (e as { payload?: { error?: string } })?.payload?.error ?? (e instanceof Error ? e.message : fallback);

export function useSceneIntake() {
  const [result, setResult] = useState<IntakeResult | null>(null);
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latestOpen = useRef<string | null>(null);

  const loadPlans = useCallback(async () => {
    try {
      const json = await adminFetch<Envelope<{ plans: PlanSummary[] }>>('/admin/scene-intake/plans?limit=25');
      if (json.success && json.data) setPlans(json.data.plans);
    } catch {
      setError('Failed to load plans');
    }
  }, []);

  useEffect(() => { void loadPlans(); }, [loadPlans]);

  /** `text` is the raw JSON the author typed; a parse error is reported without calling the server. */
  const submit = useCallback(async (text: string) => {
    setError(null);
    let body: unknown;
    try { body = JSON.parse(text); } catch { setError('Proposal is not valid JSON'); return; }
    setSubmitting(true);
    try {
      const json = await adminFetch<Envelope<IntakeResult>>('/admin/scene-intake/plans', { method: 'POST', body: JSON.stringify(body) });
      if (json.success && json.data) { setResult(json.data); await loadPlans(); }
      else setError(json.error ?? 'Submit failed');
    } catch (e) {
      setError(serverMessage(e, 'Submit failed'));
    } finally {
      setSubmitting(false);
    }
  }, [loadPlans]);

  const open = useCallback(async (planId: string) => {
    setError(null);
    latestOpen.current = planId;
    try {
      const json = await adminFetch<Envelope<IntakeResult>>(`/admin/scene-intake/plans/${planId}`);
      // Ignore a slow earlier response that resolves after a later click.
      if (latestOpen.current !== planId) return;
      if (json.success && json.data) setResult({ ...json.data, planId });
    } catch (e) {
      if (latestOpen.current === planId) setError(serverMessage(e, 'Failed to load plan'));
    }
  }, []);

  return { result, plans, submitting, error, submit, open };
}
