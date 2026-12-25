import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

vi.mock('../hooks/useStoryBuilderApi', () => ({ isGraphAuthoredPlan: vi.fn() }));
vi.mock('@/lib/client-api', () => ({
  adminFetch: vi.fn(async () => ({ success: true, data: { annotations: [] } })),
}));

import { useCritique } from '../hooks/useCritiqueApi';
import { isGraphAuthoredPlan } from '../hooks/useStoryBuilderApi';
import { adminFetch } from '@/lib/client-api';

const analyzeCalls = () => vi.mocked(adminFetch).mock.calls.filter(([url]) => url.endsWith('/analyze'));

describe('useCritique saving edits first', () => {
  beforeEach(() => vi.clearAllMocks());

  it('saves the edits, then analyzes the stored plan', async () => {
    vi.mocked(isGraphAuthoredPlan).mockResolvedValue(false);
    const saveEdits = vi.fn(async () => { expect(analyzeCalls()).toHaveLength(0); });
    const { result } = renderHook(() => useCritique('plan-1'));
    await act(async () => { await result.current.runCritique('entity', saveEdits); });
    expect(saveEdits).toHaveBeenCalledTimes(1);
    expect(analyzeCalls()).toHaveLength(1);
  });

  it('does not analyze when the save fails', async () => {
    vi.mocked(isGraphAuthoredPlan).mockResolvedValue(false);
    const { result } = renderHook(() => useCritique('plan-1'));
    await act(async () => {
      await result.current.runCritique('entity', async () => { throw new Error('Plan changed'); });
    });
    expect(result.current.error).toBe('Plan changed');
    expect(analyzeCalls()).toHaveLength(0);
  });

  it('never saves a graph-authored plan', async () => {
    vi.mocked(isGraphAuthoredPlan).mockResolvedValue(true);
    const saveEdits = vi.fn(async () => {});
    const { result } = renderHook(() => useCritique('plan-1'));
    await act(async () => { await result.current.runCritique('entity', saveEdits); });
    expect(saveEdits).not.toHaveBeenCalled();
    expect(analyzeCalls()).toHaveLength(1);
  });

  it('does not save or analyze after switching to another plan', async () => {
    let finishLookup!: (isGraph: boolean) => void;
    vi.mocked(isGraphAuthoredPlan).mockReturnValue(new Promise((resolve) => { finishLookup = resolve; }));
    const saveEdits = vi.fn(async () => {});
    const { result, rerender } = renderHook(({ id }) => useCritique(id), { initialProps: { id: 'plan-1' } });
    let run!: Promise<void>;
    await act(async () => {
      run = result.current.runCritique('entity', saveEdits);
      await vi.waitFor(() => expect(isGraphAuthoredPlan).toHaveBeenCalled());
    });
    rerender({ id: 'plan-2' });
    await act(async () => { finishLookup(false); await run; });
    expect(saveEdits).not.toHaveBeenCalled();
    expect(analyzeCalls()).toHaveLength(0);
  });
});
