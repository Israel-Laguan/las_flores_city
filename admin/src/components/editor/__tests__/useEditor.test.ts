import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

vi.mock('@/lib/client-api', () => ({ adminFetch: vi.fn() }));

import { adminFetch } from '@/lib/client-api';
import { useEditor } from '../useEditor';

const mockFetch = adminFetch as unknown as ReturnType<typeof vi.fn>;
const sentVersions: unknown[] = [];
const sentContents: unknown[] = [];
let putResult: () => Promise<unknown>;

async function openFile() {
  const hook = renderHook(() => useEditor());
  act(() => hook.result.current.setSelectedPath('characters/x/char_x.yaml'));
  await waitFor(() => expect(hook.result.current.fileContent).toBe('name: X'));
  return hook.result;
}

describe('useEditor saves', () => {
  beforeEach(() => {
    sentVersions.length = 0;
    sentContents.length = 0;
    mockFetch.mockReset();
    mockFetch.mockImplementation(async (url: string, options?: RequestInit) => {
      if (options?.method === 'PUT') {
        const body = JSON.parse(options.body as string);
        sentVersions.push(body.version);
        sentContents.push(body.content);
        return putResult();
      }
      return url.endsWith('/tree')
        ? { success: true, data: { tree: [] } }
        : { success: true, data: { content: 'name: X', version: 'v1' } };
    });
  });

  it('sends the loaded version, then the one the save returned', async () => {
    putResult = async () => ({ success: true, data: { version: 'v2' } });
    const editor = await openFile();
    for (const text of ['name: Y', 'name: Z']) {
      act(() => editor.current.handleContentChange(text));
      await act(async () => { await editor.current.handleSave(); });
    }
    expect(sentVersions).toEqual(['v1', 'v2']);
  });

  it('keeps the unsaved text and shows the server message when the file changed', async () => {
    putResult = async () => {
      throw Object.assign(new Error('API request failed: 409'), { status: 409, payload: { error: 'changed since you opened it' } });
    };
    const editor = await openFile();
    act(() => editor.current.handleContentChange('name: Mine'));
    await act(async () => { await editor.current.handleSave(); });
    expect(editor.current.saveError).toBe('changed since you opened it');
    expect(editor.current.fileContent).toBe('name: Mine');
    expect(editor.current.dirty).toBe(true);
  });

  it('ignores a second save while one is running, and keeps text typed meanwhile unsaved', async () => {
    let finish!: (value: unknown) => void;
    putResult = () => new Promise((resolve) => { finish = resolve; });
    const editor = await openFile();
    act(() => editor.current.handleContentChange('name: Y'));
    act(() => { void editor.current.handleSave(); });
    act(() => editor.current.handleContentChange('name: Later'));
    act(() => { void editor.current.handleSave(); });
    expect(sentVersions).toEqual(['v1']);

    await act(async () => finish({ success: true, data: { version: 'v2' } }));
    expect(editor.current.dirty).toBe(true);
    expect(editor.current.fileContent).toBe('name: Later');
    putResult = async () => ({ success: true, data: { version: 'v3' } });
    await act(async () => { await editor.current.handleSave(); });
    expect(sentVersions).toEqual(['v1', 'v2']);
    expect(sentContents).toEqual(['name: Y', 'name: Later']);
    expect(editor.current.dirty).toBe(false);
  });

  it('does not edit or save the previous file while the next one loads', async () => {
    const editor = await openFile();
    let loaded!: (value: unknown) => void;
    mockFetch.mockImplementationOnce(() => new Promise((resolve) => { loaded = resolve; }));
    act(() => editor.current.setSelectedPath('characters/y/char_y.yaml'));
    expect(editor.current.fileContent).toBe('');
    act(() => editor.current.handleContentChange('name: Mine'));
    await act(async () => { await editor.current.handleSave(); });
    expect(sentVersions).toEqual([]);

    await act(async () => loaded({ success: true, data: { content: 'name: Next', version: 'n1' } }));
    expect(editor.current.fileContent).toBe('name: Next');
    expect(editor.current.dirty).toBe(false);
  });
});
