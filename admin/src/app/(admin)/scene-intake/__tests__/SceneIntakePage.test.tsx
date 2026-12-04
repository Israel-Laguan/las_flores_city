import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SceneIntakePage from '../page';

const mockAdminFetch = vi.fn();
vi.mock('@/lib/client-api', () => ({ adminFetch: (...a: unknown[]) => mockAdminFetch(...a) }));

const result = {
  planId: 'abcdef12-0000-4000-8000-000000000000', status: 'draft',
  deltas: [{ entity_type: 'scene_def', entity_slug: 'new_scene', op: 'ADD' }],
  review: { ok: false, counts: { error: 1, warning: 0, hint: 0 }, issues: [{ code: 'BAD', path: 'scene', message: 'scene is invalid', severity: 'error' }] },
};

describe('SceneIntakePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAdminFetch.mockImplementation(async (url: string, init?: RequestInit) =>
      init?.method === 'POST' ? { success: true, data: result } : { success: true, data: { plans: [] } });
  });

  it('submits the typed JSON and shows the review issues', async () => {
    render(<SceneIntakePage />);
    const typed = JSON.stringify({ title: 'Typed title', description: 'd', scene: { slug: 's' } });
    fireEvent.change(screen.getByLabelText('Proposal JSON'), { target: { value: typed } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit proposal' }));
    await waitFor(() => expect(screen.getByText('scene is invalid')).toBeTruthy());
    const post = mockAdminFetch.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
    expect(post[0]).toBe('/admin/scene-intake/plans');
    expect(JSON.parse((post[1] as RequestInit).body as string).title).toBe('Typed title');
    expect(screen.getByText(/review failed/)).toBeTruthy();
  });

  it('shows the server validation message from a rejected submit', async () => {
    mockAdminFetch.mockImplementation(async (_u: string, init?: RequestInit) => {
      if (init?.method === 'POST') throw Object.assign(new Error('API request failed: 400'), { status: 400, payload: { error: 'title must be a non-empty string' } });
      return { success: true, data: { plans: [] } };
    });
    render(<SceneIntakePage />);
    fireEvent.click(screen.getByRole('button', { name: 'Submit proposal' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('title must be a non-empty string'));
  });

  it('reports invalid JSON without calling the server', async () => {
    render(<SceneIntakePage />);
    fireEvent.change(screen.getByLabelText('Proposal JSON'), { target: { value: '{nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit proposal' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/not valid JSON/));
    expect(mockAdminFetch.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(false);
  });
});
