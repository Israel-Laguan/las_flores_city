import { useCallback } from 'react';
import type { ContentPlan } from '@las-flores/shared';
import type { IntakeConflictPreview } from '@las-flores/shared';
import type { Step, GenerationStatus } from '../types';
import type { SolidifyResultLite } from '../components/ResultsStep';
import * as api from './useStoryBuilderApi';
import { createDraftPlanHandlers, refreshPlanFromDb } from './useDraftPlanApi';

type SetState<T> = (v: T | ((prev: T) => T)) => void;

export interface Callbacks {
  setLoading: SetState<boolean>;
  setError: SetState<string | null>;
  setPlan: SetState<ContentPlan | null>;
  setRevision: SetState<string | undefined>;
  setStep: SetState<Step>;
  setPlanId: SetState<string | null>;
  setSolidifyResult: SetState<SolidifyResultLite | null>;
  setGenStatus: SetState<GenerationStatus | null>;
  setConflicts: SetState<IntakeConflictPreview[]>;
  setFileConflicts: SetState<string[]>;
  description: string;
  plan: ContentPlan | null;
  /** DB revision that `plan` was loaded from. */
  revision?: string;
}

async function withLoading<T>(
  setLoading: SetState<boolean>,
  setError: SetState<string | null>,
  fn: () => Promise<T>,
): Promise<T | undefined> {
  setLoading(true);
  setError(null);
  try {
    return await fn();
  } catch (err: any) {
    setError(err?.message || String(err));
  } finally {
    setLoading(false);
  }
}

function makeGeneratePlan(cb: HandlersDeps) {
  const { setLoading, setError, setPlan, setRevision, setStep, setConflicts, setFileConflicts, setPlanId, setGenStatus, setSolidifyResult, description } = cb;
  return useCallback(async () => {
    // Cancel any pending poll timer from a previous generation
    if (_activePollTimer !== null) {
      clearTimeout(_activePollTimer);
      _activePollTimer = null;
    }

    const data = await withLoading(setLoading, setError, () => api.generatePlan(description));
    if (!data?.success || !data.data) {
      if (data) setError(data.error || 'Failed to generate plan');
      return;
    }

    // Phase 1: preview only. No planId, no scaffold, no fill. The author commits
    // via "Generate Full Plan" (handleGenerateFullPlan → POST /plan/scaffold).
    const { plan, conflicts, fileConflicts } = data.data;
    // Phase 1 preview: clear any previously-scaffolded plan state so this new
    // preview can't ship/approve over the prior plan's id.
    setPlanId(null);
    setGenStatus(null);
    setSolidifyResult(null);
    setPlan(plan);
    setRevision(undefined);
    setConflicts(conflicts ?? []);
    setFileConflicts(fileConflicts ?? []);
    setStep(2);
  }, [description, setLoading, setError, setPlan, setRevision, setStep, setConflicts, setFileConflicts, setPlanId, setGenStatus, setSolidifyResult]);
}

function makeGenerateFullPlan(cb: HandlersDeps) {
  const { setLoading, setError, setPlan, setRevision, setStep, setPlanId, setGenStatus, plan } = cb;
  return useCallback(async () => {
    if (!plan) return;
    if (_activePollTimer !== null) {
      clearTimeout(_activePollTimer);
      _activePollTimer = null;
    }

    const data = await withLoading(setLoading, setError, () => api.scaffoldPlan(plan));
    if (!data?.success || !data.data) {
      if (data) setError(data.error || 'Failed to generate full plan');
      return;
    }

    const { planId, plan: committedPlan, status } = data.data;
    setPlan(committedPlan);
    setRevision(undefined);
    setPlanId(planId);
    setStep(2);

    if (status === 'generating') {
      const terminalStates = ['done', 'failed', 'proposed'];
      const MAX_POLL_RETRIES = 3;
      let pollRetries = 0;
      const poll = async () => {
        try {
          const statusRes = await api.getGenerationStatus(planId);
          if (statusRes.success && statusRes.data) {
            pollRetries = 0;
            setGenStatus(statusRes.data as GenerationStatus);
            if (!terminalStates.includes(statusRes.data.status)) {
              await refreshPlanFromDb(planId, setPlan, setRevision);
              _activePollTimer = setTimeout(poll, 1500);
            } else {
              await refreshPlanFromDb(planId, setPlan, setRevision);
            }
          } else {
            pollRetries++;
            if (pollRetries <= MAX_POLL_RETRIES) {
              _activePollTimer = setTimeout(poll, 1500 * pollRetries);
            }
          }
        } catch (err) {
          console.warn('Generation status poll failed:', err);
          pollRetries++;
          if (pollRetries <= MAX_POLL_RETRIES) {
            _activePollTimer = setTimeout(poll, 1500 * pollRetries);
          }
        }
      };
      _activePollTimer = setTimeout(poll, 1500);
    } else {
      setGenStatus(data.data as GenerationStatus);
      await refreshPlanFromDb(planId, setPlan, setRevision);
    }
  }, [plan, setLoading, setError, setPlan, setRevision, setStep, setPlanId, setGenStatus]);
}

/** Saves the page's edits; throws if they can't be saved, e.g. the plan changed since it was loaded. */
function makeSaveEdits({ setRevision, plan, revision }: HandlersDeps) {
  return useCallback(async (planId: string) => {
    if (!plan) return;
    const saveRes = await api.updatePlan(planId, plan, revision).catch((err: any) => {
      // The server's reason (e.g. a conflict) instead of "API request failed: 409".
      throw new Error(err?.payload?.error || err?.message || String(err));
    });
    if (!saveRes.success) {
      throw new Error(saveRes.error || 'Failed to save plan edits');
    }
    // Skip if another plan or a newer copy was loaded while saving.
    setRevision(current => (current === revision ? saveRes.data?.revision : current));
  }, [setRevision, plan, revision]);
}

function makeApproveAndSolidify(cb: HandlersDeps, saveEdits: (planId: string) => Promise<void>) {
  const { setLoading, setError, setStep, setPlan, setSolidifyResult, plan } = cb;
  return useCallback(async (planId: string) => {
    if (!planId) return;
    const data = await withLoading(setLoading, setError, async () => {
      // Graph-authored plans must not send a pre-approval PUT plan_json.
      // Reuse the single ownership helper (fail-closed on lookup error).
      if (plan) {
        const isGraph = await api.isGraphAuthoredPlan(planId);
        if (isGraph) {
          return api.approveAndSolidify(planId);
        }
        await saveEdits(planId);
      }
      return api.approveAndSolidify(planId);
    });
    if (!data) return;
    if (data.success && data.data) {
      setSolidifyResult(data.data as SolidifyResultLite);
      setPlan(plan ? ({ ...plan, status: data.data.status } as ContentPlan) : plan);
      setStep(3);
    } else {
      setSolidifyResult(data.data as SolidifyResultLite ?? null);
      setError(data.error || 'Approve & Ship failed');
      setStep(3);
    }
  }, [setLoading, setError, setStep, setPlan, setSolidifyResult, plan, saveEdits]);
}

function makeRegenerateLore(cb: HandlersDeps) {
  const { setLoading, setError, setPlan, setRevision } = cb;
  return useCallback(async (planId: string, itemId: string) => {
    const data = await withLoading(setLoading, setError, () => api.regenerateLore(planId, itemId));
    if (!data) return;
    await refreshPlanFromDb(planId, setPlan, setRevision);
  }, [setLoading, setError, setPlan, setRevision]);
}

type HandlersDeps = Callbacks;

let _activePollTimer: ReturnType<typeof setTimeout> | null = null;

export function createStoryPlanHandlers(cb: Callbacks) {
  const {
    setLoading, setError, setPlan, setRevision,
  } = cb;

  const saveEdits = makeSaveEdits(cb);
  const handleGeneratePlan = makeGeneratePlan(cb);
  const handleGenerateFullPlan = makeGenerateFullPlan(cb);
  const handleApproveAndSolidify = makeApproveAndSolidify(cb, saveEdits);
  const handleRegenerateLore = makeRegenerateLore(cb);

  const { handleGenerateDrafts, handleChooseDraft } = createDraftPlanHandlers({ setLoading, setError, setPlan, setRevision });

  return {
    handleGeneratePlan, handleGenerateFullPlan,
    handleRegenerateLore, handleGenerateDrafts, handleChooseDraft,
    handleApproveAndSolidify, saveEdits,
  };
}
