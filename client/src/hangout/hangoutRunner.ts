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
  isSessionActive?: () => boolean;
  timeoutMs?: number;
}

const DEFAULT_API_BASE = 'https://api.openai.com';
const DEFAULT_MODEL = 'gpt-4o-mini';
const DEFAULT_TIMEOUT_MS = 20_000;

let sessionGeneration = 0;

/** Invalidates all in-flight hangout turns so they cannot persist rows after logout. */
export function invalidateHangoutSession(): void {
  sessionGeneration += 1;
}

async function fetchCompletionOnce(
  fetchImpl: typeof fetch,
  opts: {
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    signal: AbortSignal;
    useJsonFormat: boolean;
  },
): Promise<Response> {
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages,
    temperature: 0.7,
  };
  if (opts.useJsonFormat) {
    body.response_format = { type: 'json_object' };
  }
  return fetchImpl(`${opts.baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${opts.apiKey}`,
    },
    body: JSON.stringify(body),
    signal: opts.signal,
  });
}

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
  try {
    let llmRes = await fetchCompletionOnce(fetchImpl, {
      ...opts,
      signal: controller.signal,
      useJsonFormat: true,
    });
    if (llmRes.status === 400 || llmRes.status === 422) {
      llmRes = await fetchCompletionOnce(fetchImpl, {
        ...opts,
        signal: controller.signal,
        useJsonFormat: false,
      });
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
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('LLM request timed out. Check your local endpoint.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const MAX_REPLAY_BATCH = 5;

/**
 * Replays pending hangout intents stored in IndexedDB (bounded batch):
 * - Deletes each entry after a successful runtime submission or a permanent 4xx rejection (e.g. 409).
 * - Retains entries on transient/5xx failures.
 * - Stops immediately if the session is invalidated (logout) or eligibility changes.
 */
export async function replayPendingHangoutIntents(
  deps: Pick<HangoutRunnerDeps, 'idb' | 'submitOutcome' | 'isEligible' | 'isSessionActive'> & {
    maxBatch?: number;
  } = {},
): Promise<number> {
  const idb = deps.idb ?? hangoutIdb;
  const submitOutcome = deps.submitOutcome ?? postHangoutOutcome;
  const capturedGen = sessionGeneration;
  const sessionStillActive = () =>
    capturedGen === sessionGeneration && (!deps.isSessionActive || deps.isSessionActive());

  if (!sessionStillActive() || (deps.isEligible && !deps.isEligible())) return 0;

  const pending = (await idb.listPendingIntents()).slice(0, deps.maxBatch ?? MAX_REPLAY_BATCH);
  let replayed = 0;
  for (const item of pending) {
    if (!sessionStillActive() || (deps.isEligible && !deps.isEligible())) break;
    try {
      await submitOutcome(item.gameId, item.intent);
      if (!sessionStillActive()) break;
      await idb.deletePendingIntent(item.id);
      replayed += 1;
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (typeof status === 'number' && status >= 400 && status < 500 && sessionStillActive()) {
        await idb.deletePendingIntent(item.id).catch(() => undefined);
      }
    }
  }
  return replayed;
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
  const capturedGen = sessionGeneration;
  const sessionStillActive = () =>
    capturedGen === sessionGeneration && (!deps.isSessionActive || deps.isSessionActive());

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

  if (!sessionStillActive()) {
    return { reply: '', intent: null, syncError: 'Session ended; hangout turn discarded.' };
  }

  const { reply, intent } = parseHangoutLlmResponse(rawContent, input.context.characterId);

  await idb.appendTranscript({
    characterId: input.context.characterId,
    role: 'player',
    text: input.playerMessage.trim(),
  });
  if (reply && sessionStillActive()) {
    await idb.appendTranscript({
      characterId: input.context.characterId,
      role: 'npc',
      text: reply,
      vibe: intent?.daily_vibe,
    });
  }

  if (!intent) return { reply, intent };
  if (!input.gameId) {
    return { reply, intent, syncError: 'No active runtime game session; saved locally only.' };
  }
  if (!sessionStillActive()) {
    return { reply, intent, syncError: 'Session ended; hangout sync skipped.' };
  }
  if (deps.isEligible && !deps.isEligible()) {
    return { reply, intent, syncError: 'Sync skipped: authored beat became active.' };
  }

  await replayPendingHangoutIntents({
    idb,
    submitOutcome,
    isEligible: deps.isEligible,
    isSessionActive: sessionStillActive,
  }).catch(() => 0);

  try {
    const serverSync = await submitOutcome(input.gameId, intent);
    return { reply, intent, serverSync };
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if ((!status || status >= 500) && sessionStillActive()) {
      await idb.savePendingIntent(input.gameId, intent).catch(() => undefined);
    }
    return {
      reply,
      intent,
      syncError: err instanceof Error ? err.message : 'Failed to sync hangout outcome',
    };
  }
}
