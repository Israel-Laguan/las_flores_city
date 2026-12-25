'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { adminFetch } from '@/lib/client-api';

// Module-level dirty flag so other components (e.g. PipelinePage) can guard
// router-driven navigations when the raw editor has unsaved changes.
let __editorDirty = false;
export function isEditorDirty(): boolean {
  return __editorDirty;
}
function setEditorDirty(value: boolean): void {
  __editorDirty = value;
}

interface FileEntry {
  path: string;
  name: string;
  type: string;
  size: number;
  modifiedAt: string;
}

export function useEditor() {
  const [tree, setTree] = useState<FileEntry[]>([]);
  const [treeLoading, setTreeLoading] = useState(true);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState('');
  const [originalContent, setOriginalContent] = useState('');
  // The loaded file's version; null until the selected file has loaded, which blocks edits. Replaced
  // on every load, so a save still in flight cannot change the next file's state.
  const baseRef = useRef<{ version: string } | null>(null);
  const contentRef = useRef('');
  const savingRef = useRef(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [filter, setFilter] = useState('');
  const [expandedTypes, setExpandedTypes] = useState<Set<string>>(new Set());

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const data = await adminFetch<{ success: boolean; data?: { tree: FileEntry[] } }>('/admin/content/tree');
        if (active && data.success && data.data) {
          setTree(data.data.tree);
          setExpandedTypes(new Set(data.data.tree.map(f => f.type)));
        }
      } catch { if (active) setTreeError('Failed to load file tree'); } finally { if (active) setTreeLoading(false); }
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    // Never show, edit or save the previous file's text under the new path.
    baseRef.current = null;
    setFileContent(''); setOriginalContent(''); setDirty(false); setSaveError(null); setSaveSuccess(false);
    if (!selectedPath) {
      setEditorDirty(false);
      return;
    }
    let active = true;
    (async () => {
      try {
        const data = await adminFetch<{ success: boolean; data?: { content: string; version: string }; error?: string }>(
          `/admin/content/file?path=${encodeURIComponent(selectedPath)}`,
        );
        if (active && data.success && data.data) {
          setFileContent(data.data.content);
          setOriginalContent(data.data.content);
          baseRef.current = { version: data.data.version };
          setDirty(false); setSaveError(null); setSaveSuccess(false);
        } else if (active) { setSaveError(data.error || 'Failed to load file'); }
      } catch { if (active) setSaveError('Failed to load file'); }
    })();
    return () => { active = false; };
  }, [selectedPath]);

  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  useEffect(() => {
    setEditorDirty(dirty);
    return () => { if (dirty) setEditorDirty(false); };
  }, [dirty]);

  const handleSave = useCallback(async () => {
    const base = baseRef.current;
    // Ctrl+S skips the disabled button: a second save would send the version the first one replaces.
    if (!selectedPath || !dirty || !base || savingRef.current) return;
    savingRef.current = true;
    setSaving(true); setSaveError(null); setSaveSuccess(false);
    try {
      const data = await adminFetch<{ success: boolean; data?: { version: string }; error?: string }>(
        '/admin/content/file', { method: 'PUT', body: JSON.stringify({ path: selectedPath, content: fileContent, version: base.version }) },
      );
      if (data.success && data.data) base.version = data.data.version;
      if (baseRef.current !== base) return; // another file was opened meanwhile
      if (data.success) { setOriginalContent(fileContent); setDirty(contentRef.current !== fileContent); setSaveSuccess(true); setTimeout(() => setSaveSuccess(false), 3000); }
      else { setSaveError(data.error || 'Save failed'); }
    } catch (err: any) { if (baseRef.current === base) setSaveError(err?.payload?.error || 'Save request failed'); } finally { savingRef.current = false; setSaving(false); }
  }, [selectedPath, dirty, fileContent]);

  const handleContentChange = (value: string) => {
    if (!baseRef.current) return;
    contentRef.current = value;
    setFileContent(value); setDirty(value !== originalContent); setSaveSuccess(false);
  };

  const toggleType = (type: string) => {
    setExpandedTypes(prev => { const next = new Set(prev); if (next.has(type)) next.delete(type); else next.add(type); return next; });
  };

  return {
    tree, treeLoading, treeError, selectedPath, fileContent, dirty, saving, saveError, saveSuccess, filter, expandedTypes,
    setFilter, setSelectedPath, toggleType, handleSave, handleContentChange,
  };
}