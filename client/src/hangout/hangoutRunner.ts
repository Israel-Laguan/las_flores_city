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
  isEligible?: () => boolean;
  timeoutMs?: number;
}

const DEFAULT_API_BASE = 'https://api.openai.com';
const DEFAULT_MODEL = 'gpt-4o-mini';
const DEFAULT_TIMEOUT_MS = 20_000;

async function callLlmEndpoint(
  fetchImpl: typeof fetch,
  opts: {
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    timeoutMs: number;
  },
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  let llmRes: Response;
  try {
    llmRes = await fetchImpl(`${opts.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${opts.apiKey}`,
      },
      body: JSON.stringify({
        model: opts.model,
        messages: opts.messages,
        temperature: 0.7,
        response_format: { type: 'json_object' },
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('LLM request timed out. Check your local endpoint.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  if (!llmRes.ok) {
    const errBody = await llmRes.json().catch(() => ({}));
    throw new Error(
      (errBody as { error?: { message?: string } }).error?.message || `LLM error: ${llmRes.status}`,
    );
  }

  const llmJson = (await llmRes.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return llmJson.choices?.[0]?.message?.content ?? '';
}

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

  const rawContent = await callLlmEndpoint(fetchImpl, {
    baseUrl: (credential.apiBaseUrl || DEFAULT_API_BASE).replace(/\/$/, ''),
    apiKey: credential.apiKey,
    model: credential.model || DEFAULT_MODEL,
    messages: built.messages,
    timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });
  const { reply, intent } = parseHangoutLlmResponse(rawContent, input.context.characterId);

  await idb.appendTranscript({
    characterId: input.context.characterId,
    role: 'player',
    text: input.playerMessage.trim(),
  });
  if (reply) {
    await idb.appendTranscript({
      characterId: input.context.characterId,
      role: 'npc',
      text: reply,
      vibe: intent?.daily_vibe,
    });
  }

  if (!intent) {
    return { reply, intent };
  }
  if (!input.gameId) {
    return { reply, intent, syncError: 'No active runtime game session; saved locally only.' };
  }
  if (deps.isEligible && !deps.isEligible()) {
    return { reply, intent, syncError: 'Sync skipped: authored beat became active.' };
  }

  try {
    const serverSync = await submitOutcome(input.gameId, intent);
    await idb.deletePendingIntent(`${input.gameId}:${intent.character_id}`).catch(() => undefined);
    return { reply, intent, serverSync };
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (!status || status >= 500) {
      await idb.savePendingIntent(input.gameId, intent).catch(() => undefined);
    }
    return {
      reply,
      intent,
      syncError: err instanceof Error ? err.message : 'Failed to sync hangout outcome',
    };
  }
}
