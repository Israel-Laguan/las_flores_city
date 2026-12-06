import type { HangoutOutcomePayload, HangoutOutcomeResponse } from '../hangout/types';

export interface DiscoveredEndingDTO {
  playerId: string;
  characterId: string;
  endingId: string;
  firstUnlockedAt: string;
}

const RUNTIME_BASE = '/api/runtime';

export async function requestRuntime<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${RUNTIME_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...init?.headers,
    },
    credentials: 'same-origin',
  });

  if (!res.ok) {
    const payload = await res.json().catch(() => ({}));
    const message = (payload as { error?: string }).error || `Runtime API error: ${res.status}`;
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  const payload = await res.json();
  return ((payload as { data?: T }).data ?? payload) as T;
}

/**
 * Submits ONLY the clamped hangout outcome intent (`character_id`, `familiarity_delta?`, `daily_vibe?`)
 * to POST /api/runtime/games/:gameId/hangout.
 */
export async function postHangoutOutcome(
  gameId: string,
  intent: HangoutOutcomePayload,
): Promise<HangoutOutcomeResponse> {
  const sanitized: HangoutOutcomePayload = {
    character_id: intent.character_id,
  };
  if (intent.familiarity_delta !== undefined) sanitized.familiarity_delta = intent.familiarity_delta;
  if (intent.daily_vibe !== undefined) sanitized.daily_vibe = intent.daily_vibe;

  return requestRuntime<HangoutOutcomeResponse>(`/games/${encodeURIComponent(gameId)}/hangout`, {
    method: 'POST',
    body: JSON.stringify(sanitized),
  });
}

function isDiscoveredEndingDTO(value: unknown): value is DiscoveredEndingDTO {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.playerId === 'string' &&
    r.playerId.length > 0 &&
    typeof r.characterId === 'string' &&
    r.characterId.length > 0 &&
    typeof r.endingId === 'string' &&
    r.endingId.length > 0 &&
    typeof r.firstUnlockedAt === 'string'
  );
}

/** Fetches the player-scoped Ending Codex from GET /api/runtime/endings. */
export async function getEndingCodex(): Promise<DiscoveredEndingDTO[]> {
  const data = await requestRuntime<{ endings?: unknown }>('/endings');
  if (!data || !Array.isArray(data.endings) || !data.endings.every(isDiscoveredEndingDTO)) {
    throw new Error('Malformed endings response from runtime API');
  }
  return data.endings;
}
