import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

vi.mock('../hooks/useStoryBuilderApi', () => {
  const updatePlan = vi.fn(async () => ({ success: true, data: { revision: 'rev-2' } }));
  const scaffoldPlan = vi.fn(async () => ({ success: true, data: { planId: 'scaffold-plan', status: 'done' } }));
  const approveAndSolidify = vi.fn(async () => ({ success: true, data: { status: 'verified' } }));
  const generatePlan = vi.fn(async () => ({ success: true, data: { plan: { id: 'preview', items: [] }, conflicts: [], fileConflicts: [], status: 'preview' } }));
  const loadPlanFromDb = vi.fn(async () => ({ success: true, data: { plan_json: { id: 'scaffold-plan', items: [] }, description: '' } }));
  const isGraphAuthoredPlan = vi.fn(async () => false);
  return { updatePlan, scaffoldPlan, approveAndSolidify, generatePlan, loadPlanFromDb, isGraphAuthoredPlan, __esModule: true };
});

vi.mock('@/lib/client-api', () => ({
  adminFetch: vi.fn(async () => ({ success: true, data: { deltas: [] } })),
}));

import { createStoryPlanHandlers } from '../hooks/useStoryPlanApiHandlers';
import * as api from '../hooks/useStoryBuilderApi';
import type { ContentPlan } from '@las-flores/shared';

function makePlan(overrides: Partial<ContentPlan> = {}): ContentPlan {
  return {
    id: '00000000-0000-0000-0000-000000000001',
    description: 'plan',
    items: [{ id: '00000000-0000-0000-0000-000000000002', type: 'character', action: 'create', name: 'Diego', slug: 'diego', fields: { title: 'Edited' }, assetNeeds: [], dependsOn: [] }],
    links: [],
    status: 'proposed',
    ...overrides,
  };
}

function makeCallbacks(extras: Record<string, unknown> = {}) {
  return {
    setLoading: vi.fn(),
    setError: vi.fn(),
    setPlan: vi.fn(),
    setRevision: vi.fn(),
    setStep: vi.fn(),
    setPlanId: vi.fn(),
    setSolidifyResult: vi.fn(),
    setConflicts: vi.fn(),
    setFileConflicts: vi.fn(),
    setGenStatus: vi.fn(),
    description: 'desc',
    plan: makePlan(),
    ...extras,
  };
}

describe('useStoryPlanApiHandlers edit fidelity (M13)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('persists edited plan before approve-and-solidify (legacy plan, no deltas)', async () => {
    const plan = makePlan();
    let current: string | undefined = 'rev-1';
    const setRevision = vi.fn((update: any) => { current = update(current); });
    const handlers = renderHook(() =>
      createStoryPlanHandlers(makeCallbacks({ plan, revision: 'rev-1', setRevision }) as any),
    ).result.current;

    await act(async () => {
      await handlers.handleApproveAndSolidify('plan-1');
    });

    expect(api.updatePlan).toHaveBeenCalledWith('plan-1', plan, 'rev-1');
    expect(current).toBe('rev-2');
    expect(api.approveAndSolidify).toHaveBeenCalledWith('plan-1');
  });

  it('a save that ends after another plan was loaded keeps that plan\'s revision', async () => {
    let current: string | undefined = 'rev-1';
    const setRevision = vi.fn((update: any) => { current = update(current); });
    const handlers = renderHook(() =>
      createStoryPlanHandlers(makeCallbacks({ revision: 'rev-1', setRevision }) as any),
    ).result.current;

    const saving = handlers.saveEdits('plan-1');
    current = 'other-plan-rev';
    await saving;

    expect(setRevision).toHaveBeenCalled();
    expect(current).toBe('other-plan-rev');
  });

  it('does not ship when the plan changed since it was loaded', async () => {
    // What adminFetch throws for a 409.
    vi.mocked(api.updatePlan).mockRejectedValueOnce(
      Object.assign(new Error('API request failed: 409'), { payload: { error: 'Plan changed since it was loaded' } }),
    );
    const setError = vi.fn();
    const handlers = renderHook(() =>
      createStoryPlanHandlers(makeCallbacks({ revision: 'rev-1', setError }) as any),
    ).result.current;

    await act(async () => {
      await handlers.handleApproveAndSolidify('plan-1');
    });

    expect(setError).toHaveBeenCalledWith('Plan changed since it was loaded');
    expect(api.approveAndSolidify).not.toHaveBeenCalled();
  });

  it('skips updatePlan before approve-and-solidify for graph-backed plans', async () => {
    const { isGraphAuthoredPlan } = await import('../hooks/useStoryBuilderApi');
    // Mock isGraphAuthoredPlan to return true for graph-backed plans
    (isGraphAuthoredPlan as ReturnType<typeof vi.fn>).mockResolvedValueOnce(true);

    const plan = makePlan();
    const handlers = renderHook(() =>
      createStoryPlanHandlers(makeCallbacks({ plan }) as any),
    ).result.current;

    await act(async () => {
      await handlers.handleApproveAndSolidify('plan-graph-1');
    });

    expect(api.updatePlan).not.toHaveBeenCalled();
    expect(api.approveAndSolidify).toHaveBeenCalledWith('plan-graph-1');
  });
});

describe('two-phase intake (M20)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('generatePlan is preview-only: sets plan + conflicts, no planId, no scaffold', async () => {
    const plan = makePlan();
    const setPlan = vi.fn();
    const setStep = vi.fn();
    const setPlanId = vi.fn();
    const setConflicts = vi.fn();
    const setFileConflicts = vi.fn();
    const handlers = renderHook(() =>
      createStoryPlanHandlers(makeCallbacks({ plan, setPlan, setStep, setPlanId, setConflicts, setFileConflicts }) as any),
    ).result.current;

    await act(async () => {
      await handlers.handleGeneratePlan();
    });

    expect(api.generatePlan).toHaveBeenCalledWith('desc');
    expect(setPlan).toHaveBeenCalled();
    expect(setConflicts).toHaveBeenCalledWith([]);
    expect(setFileConflicts).toHaveBeenCalledWith([]);
    expect(setStep).toHaveBeenCalledWith(2);
    expect(api.scaffoldPlan).not.toHaveBeenCalled();
    // preview-only: planId is deliberately reset to null so a new preview can't
    // ship/approve over a previously-scaffolded plan's id (generation isolation).
    expect(setPlanId).toHaveBeenCalledWith(null);
  });

  it('handleGenerateFullPlan scaffolds the outline and adopts the planId', async () => {
    const plan = makePlan();
    const setPlan = vi.fn();
    const setStep = vi.fn();
    const setPlanId = vi.fn();
    const handlers = renderHook(() =>
      createStoryPlanHandlers(makeCallbacks({ plan, setPlan, setStep, setPlanId }) as any),
    ).result.current;

    await act(async () => {
      await handlers.handleGenerateFullPlan();
    });

    expect(api.scaffoldPlan).toHaveBeenCalledWith(plan);
    expect(setPlanId).toHaveBeenCalledWith('scaffold-plan');
    expect(setStep).toHaveBeenCalledWith(2);
  });
});
