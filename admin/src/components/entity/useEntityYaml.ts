'use client';

import { useState, useLayoutEffect, useCallback, useRef, useEffect } from 'react';
import { adminFetch } from '@/lib/client-api';

// Isomorphic layout effect: useLayoutEffect in browser, useEffect during SSR
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface EntityYamlState<T = Record<string, unknown>> {
  yaml: T | null;
  path: string | null;
  /** Version of the file `yaml` came from; a save must send it back. */
  version: string | null;
  loading: boolean;
  error: string | null;
}

export interface UseEntityYamlReturn<T = Record<string, unknown>> extends EntityYamlState<T> {
  refetch: () => void;
}

export function useEntityYaml<T = Record<string, unknown>>(type: string, id: string): UseEntityYamlReturn<T> {
  const [state, setState] = useState<EntityYamlState<T>>({
    yaml: null,
    path: null,
    version: null,
    loading: true,
    error: null,
  });

  // The (type, id) this component is CURRENTLY rendering. In-flight responses
  // that resolve after the caller navigated to a different entity are
  // discarded so a stale payload can never overwrite the new entity's content.
  const activeKeyRef = useRef(`${type}:${id}`);

  // Monotonically increasing counter so overlapping refetch() calls for the
  // same entity can only update state if they are the latest request.
  const requestVersionRef = useRef(0);

  // Update the active key in an isomorphic layout effect so an interrupted
  // navigation sets the new key synchronously before paint (browser) or
  // asynchronously after paint (SSR), closing the race window where a late
  // response from the old entity could still render.
  useIsomorphicLayoutEffect(() => {
    activeKeyRef.current = `${type}:${id}`;
  }, [type, id]);

  const fetchYaml = useCallback(async (signal?: AbortSignal) => {
    if (!type || !id) {
      setState((prev) => ({ ...prev, loading: false }));
      return;
    }
    const key = `${type}:${id}`;
    if (activeKeyRef.current !== key) return;
    const requestVersion = ++requestVersionRef.current;
    // Clear previous content immediately: a stale draft/path from the prior
    // entity must never render (or save) under the new (type, id) while the
    // fresh fetch is in flight.
    setState({ yaml: null, path: null, version: null, loading: true, error: null });
    try {
      const data = await adminFetch<{ success: boolean; data?: { path: string; yaml: T; version: string }; error?: string }>(
        `/admin/content/by-id?type=${encodeURIComponent(type)}&id=${encodeURIComponent(id)}`,
        signal ? { signal } : {},
      );
      if (
        signal?.aborted ||
        activeKeyRef.current !== key ||
        requestVersion !== requestVersionRef.current
      )
        return;
      if (data.success && data.data) {
        setState({ yaml: data.data.yaml, path: data.data.path, version: data.data.version, loading: false, error: null });
      } else {
        setState({ yaml: null, path: null, version: null, loading: false, error: data.error || 'Failed to load content' });
      }
    } catch (err: any) {
      if (
        signal?.aborted ||
        activeKeyRef.current !== key ||
        requestVersion !== requestVersionRef.current
      )
        return;
      setState({ yaml: null, path: null, version: null, loading: false, error: err?.status === 404 ? 'Not found' : 'Failed to load content' });
    }
  }, [type, id]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchYaml(controller.signal);
    // Abort the in-flight request when the key changes or the component
    // unmounts, so a slow response from a previous entity cannot land here.
    return () => controller.abort();
  }, [fetchYaml]);

  return { ...state, refetch: () => void fetchYaml() };
}
