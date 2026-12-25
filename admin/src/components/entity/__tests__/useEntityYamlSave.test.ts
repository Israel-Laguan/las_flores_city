import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

import { useEntityYamlSave } from '../useEntityYamlSave';

vi.mock('@/lib/client-api', () => ({
  adminFetch: vi.fn(),
}));

import { adminFetch } from '@/lib/client-api';

describe('useEntityYamlSave', () => {
  beforeEach(() => {
    (adminFetch as ReturnType<typeof vi.fn>).mockReset();
    (adminFetch as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { path: 'x', version: 'v2', modifiedAt: 'now' } });
  });

  it('save PUTs a stringified YAML and resets state', async () => {
    const { result } = renderHook(() => useEntityYamlSave());
    expect(result.current.saving).toBe(false);
    expect(result.current.success).toBe(false);
    expect(result.current.error).toBeNull();
    await act(async () => {
      await result.current.save('characters/x/char_x.yaml', { id: '1', name: 'X' }, { version: 'v1' });
    });
    expect(adminFetch).toHaveBeenCalledTimes(1);
    const [url, options] = (adminFetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/admin/content/file');
    expect(options.method).toBe('PUT');
    const body = JSON.parse(options.body as string);
    expect(body.path).toBe('characters/x/char_x.yaml');
    expect(body.content).toContain('name: X');
    expect(body.version).toBe('v1');
    expect(result.current.saving).toBe(false);
    expect(result.current.success).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it('shows the server message and keeps the old version when the file changed', async () => {
    (adminFetch as ReturnType<typeof vi.fn>).mockRejectedValue(
      Object.assign(new Error('API request failed: 409'), { status: 409, payload: { error: 'changed since you opened it' } }),
    );
    const { result } = renderHook(() => useEntityYamlSave());
    const base = { version: 'v1' };
    await act(async () => { await result.current.save('x.yaml', { id: '1' }, base); });
    expect(result.current.error).toBe('changed since you opened it');
    expect(base.version).toBe('v1');
  });

  it('records the new version even when an edit during the save superseded it', async () => {
    const { result } = renderHook(() => useEntityYamlSave());
    const base = { version: 'v1' };
    await act(async () => {
      const saving = result.current.save('x.yaml', { id: '1' }, base);
      result.current.reset();
      await saving;
    });
    expect(base.version).toBe('v2');
  });

  it('a save started during another one waits and sends the version it returned', async () => {
    const { result } = renderHook(() => useEntityYamlSave());
    const base = { version: 'v1' };
    await act(async () => {
      const first = result.current.save('x.yaml', { id: '1' }, base);
      result.current.reset();
      await Promise.all([first, result.current.save('x.yaml', { id: '1', name: 'Later' }, base)]);
    });
    const sent = (adminFetch as ReturnType<typeof vi.fn>).mock.calls.map(([, options]) => JSON.parse(options.body).version);
    expect(sent).toEqual(['v1', 'v2']);
  });

  it('migrate POSTs to /admin/content/migrate', async () => {
    (adminFetch as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: {} });
    const { result } = renderHook(() => useEntityYamlSave());
    await act(async () => result.current.migrate());
    const [url, options] = (adminFetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/admin/content/migrate');
    expect(options.method).toBe('POST');
  });
});
