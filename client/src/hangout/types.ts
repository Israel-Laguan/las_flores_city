export const HANGOUT_VIBES = ['calm', 'playful', 'tense', 'warm', 'distant'] as const;
export type HangoutVibe = (typeof HANGOUT_VIBES)[number];

export const HANGOUT_MAX_FAMILIARITY_DELTA = 2 as const;

export interface LocalAiCredential {
  id: 'default';
  apiKey: string;
  apiBaseUrl?: string;
  model?: string;
  updatedAt: string;
}

export interface LocalPromptOverride {
  characterId: string;
  instructions: string;
  updatedAt: string;
}

export interface HangoutTranscriptEntry {
  id: string;
  characterId: string;
  role: 'player' | 'npc';
  text: string;
  createdAt: string;
  seq?: number;
  vibe?: HangoutVibe;
}

export type HangoutPosture =
  | 'WARM'
  | 'GUARDED'
  | 'VOLATILE_ROMANCE'
  | 'RECONCILIATORY'
  | 'DISTANCED'
  | 'BROKEN'
  | 'ENDED'
  | 'NEUTRAL';

/** Read-only narrative context passed to the local LLM (no raw numeric stats). */
export interface HangoutContext {
  characterId: string;
  characterName: string;
  characterLore: string;
  sceneName: string;
  timeOfDay: 'day' | 'sunset' | 'night';
  mood?: string;
  posture: HangoutPosture | string;
}

/** Strictly clamped payload sent to POST /api/runtime/games/:gameId/hangout. */
export interface HangoutOutcomePayload {
  character_id: string;
  familiarity_delta?: number;
  daily_vibe?: HangoutVibe;
}

export interface HangoutOutcomeResponse {
  characterId: string;
  day: number;
  requested: { familiarityDelta?: number; dailyVibe?: HangoutVibe };
  applied: { familiarityDelta?: number; dailyVibe?: HangoutVibe };
  relationship: { familiarity: number; dailyVibe: string | null };
}

export interface HangoutTurnResult {
  reply: string;
  intent: HangoutOutcomePayload | null;
  serverSync?: HangoutOutcomeResponse;
  syncError?: string;
}

export interface PendingHangoutIntent {
  id: string;
  gameId: string;
  intent: HangoutOutcomePayload;
  createdAt: string;
}
