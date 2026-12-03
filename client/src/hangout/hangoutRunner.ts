import { hangoutIdb, type HangoutIdbStore } from './hangoutIdb';
import { parseHangoutLlmResponse } from './outcomeParser';
import { buildHangoutPrompt } from './promptBuilder';
import type {
  HangoutContext,
  HangoutOutcomePayload,
  HangoutOutcomeResponse,
  HangoutTurnResult,
} from './types';
import { postHangoutOutcome } from '../utils/runtimeApi';

export interface HangoutRunnerDeps {
  idb?: HangoutIdbStore;
  fetchImpl?: typeof fetch;
  submitOutcome?: (gameId: string, intent: HangoutOutcomePayload) => Promise<HangoutOutcomeResponse>;
}

const DEFAULT_API_BASE = 'https://api.openai.com';
const DEFAULT_MODEL = 'gpt-4o-mini';

/**
 * Executes a single local AI Hangout turn:
 * 1) Reads API key + custom prompt + transcript from browser IndexedDB only.
 * 2) Calls player's OpenAI-compatible endpoint directly from the browser.
 * 3) Clamps outcome and sends ONLY `{ character_id, familiarity_delta?, daily_vibe? }` to runtime.
 */
export async function runHangoutTurn(
  input: {
    gameId?: string;
    context: HangoutContext;
    playerMessage: string;
  },
  deps: HangoutRunnerDeps = {},
): Promise<HangoutTurnResult> {
  const idb = deps.idb ?? hangoutIdb;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const submitOutcome = deps.submitOutcome ?? postHangoutOutcome;

  const credential = await idb.getCredential();
  if (!credential?.apiKey) {
    throw new Error('No local AI API key configured in IndexedDB. Open Settings → Manage AI Key.');
  }

  const [charOverride, defaultOverride, recentTranscript] = await Promise.all([
    idb.getPromptOverride(input.context.characterId),
    idb.getPromptOverride('default'),
    idb.listTranscript(input.context.characterId, 6),
  ]);

  const customInstructions = [defaultOverride?.instructions, charOverride?.instructions]
    .filter((s): s is string => Boolean(s && s.trim()))
    .join('\n');

  const built = buildHangoutPrompt(input.context, {
    playerMessage: input.playerMessage,
    customInstructions: customInstructions || undefined,
    recentTranscript,
  });

  const baseUrl = (credential.apiBaseUrl || DEFAULT_API_BASE).replace(/\/$/, '');
  const model = credential.model || DEFAULT_MODEL;

  const llmRes = await fetchImpl(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${credential.apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: built.messages,
      temperature: 0.7,
    }),
  });

  if (!llmRes.ok) {
    const errBody = await llmRes.json().catch(() => ({}));
    throw new Error((errBody as { error?: { message?: string } }).error?.message || `LLM error: ${llmRes.status}`);
  }

  const llmJson = (await llmRes.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const rawContent = llmJson.choices?.[0]?.message?.content ?? '';
  const { reply, intent } = parseHangoutLlmResponse(rawContent, input.context.characterId);

  await idb.appendTranscript({
    characterId: input.context.characterId,
    role: 'player',
    text: input.playerMessage.trim(),
  });
  await idb.appendTranscript({
    characterId: input.context.characterId,
    role: 'npc',
    text: reply,
    vibe: intent?.daily_vibe,
  });

  if (!intent || !input.gameId) {
    return { reply, intent };
  }

  try {
    const serverSync = await submitOutcome(input.gameId, intent);
    return { reply, intent, serverSync };
  } catch (err) {
    return {
      reply,
      intent,
      syncError: err instanceof Error ? err.message : 'Failed to sync hangout outcome',
    };
  }
}
