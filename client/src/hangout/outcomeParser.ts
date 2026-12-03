import {
  HANGOUT_MAX_FAMILIARITY_DELTA,
  HANGOUT_VIBES,
  type HangoutOutcomePayload,
  type HangoutVibe,
} from './types';

export interface ParsedHangoutResponse {
  reply: string;
  intent: HangoutOutcomePayload | null;
}

function clampDelta(n: number): number {
  const rounded = Math.trunc(n);
  const clamped = Math.min(
    HANGOUT_MAX_FAMILIARITY_DELTA,
    Math.max(-HANGOUT_MAX_FAMILIARITY_DELTA, rounded),
  );
  return clamped === 0 ? 0 : clamped;
}

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

/**
 * Parses an LLM response and strictly clamps/filters the outcome to
 * `{ character_id, familiarity_delta?: -2..2, daily_vibe?: HangoutVibe }`.
 * Drops all forbidden keys (status, posture, trust, flags, endings, free-text).
 */
export function parseHangoutLlmResponse(rawText: string, characterId: string): ParsedHangoutResponse {
  const cleaned = stripCodeFences(rawText);
  let parsed: Record<string, unknown> | null = null;

  try {
    const candidate = JSON.parse(cleaned);
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      parsed = candidate as Record<string, unknown>;
    }
  } catch {
    // Plain-text fallback if model ignored JSON mode.
    return { reply: rawText.trim(), intent: null };
  }

  if (!parsed) {
    return { reply: rawText.trim(), intent: null };
  }

  const reply = typeof parsed.reply === 'string' && parsed.reply.trim()
    ? parsed.reply.trim()
    : rawText.trim();

  const rawOutcome = parsed.outcome;
  if (!rawOutcome || typeof rawOutcome !== 'object' || Array.isArray(rawOutcome)) {
    return { reply, intent: null };
  }

  const outcomeObj = rawOutcome as Record<string, unknown>;
  const intent: HangoutOutcomePayload = { character_id: characterId };
  let hasField = false;

  if (typeof outcomeObj.familiarity_delta === 'number' && Number.isFinite(outcomeObj.familiarity_delta)) {
    intent.familiarity_delta = clampDelta(outcomeObj.familiarity_delta);
    hasField = true;
  }

  if (
    typeof outcomeObj.daily_vibe === 'string' &&
    (HANGOUT_VIBES as readonly string[]).includes(outcomeObj.daily_vibe)
  ) {
    intent.daily_vibe = outcomeObj.daily_vibe as HangoutVibe;
    hasField = true;
  }

  return { reply, intent: hasField ? intent : null };
}
