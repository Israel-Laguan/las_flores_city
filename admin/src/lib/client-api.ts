'use client';

const SERVER_URL = process.env.NEXT_PUBLIC_SERVER_URL || 'http://localhost:3000';

export async function adminFetch<T = unknown>(
  url: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);

  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(`${SERVER_URL}${url}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (!response.ok) {
    const error = new Error(`API request failed: ${response.status}`) as Error & {
      status?: number;
      payload?: unknown;
    };
    error.status = response.status;
    // Keep the message stable for existing callers; expose the JSON body (e.g. { error }) for those that want it.
    error.payload = await response.json().catch(() => undefined);
    throw error;
  }

  return response.json();
}

export function serverAssetUrl(path: string): string {
  return `${SERVER_URL}/admin/asset?path=${encodeURIComponent(path)}`;
}
