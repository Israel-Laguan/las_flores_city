import { describe, expect, it, vi } from 'vitest';
import { HangoutIdbStore } from '../../src/hangout/hangoutIdb';
import {
  invalidateHangoutSession,
  replayPendingHangoutIntents,
  runHangoutTurn,
} from '../../src/hangout/hangoutRunner';
import { parseHangoutLlmResponse } from '../../src/hangout/outcomeParser';
import { isHangoutEligible } from '../../src/hangout/postureCues';
import { buildHangoutPrompt } from '../../src/hangout/promptBuilder';
import { createMemoryIdbFactory } from './helpers/memoryIdb';

describe('AI Hangout (#167)', () => {
  it('stores credentials, prompt overrides, and transcripts strictly in IndexedDB', async () => {
    const idb = new HangoutIdbStore(createMemoryIdbFactory());
    await idb.saveCredential({ apiKey: 'sk-local-secret', model: 'gpt-4o-mini' });
    await idb.savePromptOverride('elena', 'Keep it concise and noir.');
    await idb.appendTranscript({ characterId: 'elena', role: 'player', text: 'Grab a coffee?' });

    expect((await idb.getCredential())?.apiKey).toBe('sk-local-secret');
    expect((await idb.getPromptOverride('elena'))?.instructions).toContain('noir');
    expect(await idb.listTranscript('elena')).toHaveLength(1);
    expect(await idb.listTranscript('elena', 0)).toEqual([]);

    await idb.clearTranscript('elena');
    expect(await idb.listTranscript('elena')).toHaveLength(0);

    await idb.clearAll();
    expect(await idb.getCredential()).toBeNull();
    expect(await idb.getPromptOverride('elena')).toBeNull();
  });

  it('builds prompts with sanitized posture cues and zero raw numeric stats', () => {
    const built = buildHangoutPrompt(
      {
        characterId: 'elena',
        characterName: 'Elena',
        characterLore: 'Former netrunner.',
        sceneName: 'Neon Noodle Bar',
        timeOfDay: 'night',
        posture: 'BROKEN',
      },
      { playerMessage: 'Can we talk?' },
    );

    expect(built.system).toContain('HARD BOUNDARY');
    expect(built.system).toContain('NEVER mention numeric stats');
    expect(built.messages.at(-1)?.content).toBe('Can we talk?');
  });

  it('clamps familiarity_delta to ±2 and strips forbidden outcome fields', () => {
    const parsed = parseHangoutLlmResponse(
      JSON.stringify({
        reply: 'Fine, one drink.',
        outcome: {
          familiarity_delta: 99,
          daily_vibe: 'warm',
          status: 'PARTNER',
          posture: 'WARM',
          trust: 100,
          flags: { married: true },
        },
      }),
      'elena',
    );

    expect(parsed.reply).toBe('Fine, one drink.');
    expect(parsed.intent).toEqual({
      character_id: 'elena',
      familiarity_delta: 2,
      daily_vibe: 'warm',
    });

    const missingReply = parseHangoutLlmResponse(
      JSON.stringify({ outcome: { daily_vibe: 'calm' } }),
      'elena',
    );
    expect(missingReply.reply).toBe('');
    expect(missingReply.intent).toEqual({ character_id: 'elena', daily_vibe: 'calm' });
  });

  it('sends only clamped outcome intent to runtime and never leaks keys or prompts', async () => {
    const idb = new HangoutIdbStore(createMemoryIdbFactory());
    await idb.saveCredential({ apiKey: 'sk-never-send-to-server' });
    await idb.savePromptOverride('default', 'GLOBAL DEFAULT TONE');
    await idb.savePromptOverride('elena', 'PRIVATE CUSTOM PROMPT');

    const submitOutcome = vi.fn(async () => ({
      characterId: 'elena',
      day: 3,
      requested: { familiarityDelta: -2, dailyVibe: 'tense' as const },
      applied: { familiarityDelta: -2, dailyVibe: 'tense' as const },
      relationship: { familiarity: 18, dailyVibe: 'tense' },
    }));

    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ reply: 'Not tonight.', outcome: { familiarity_delta: -9, daily_vibe: 'tense' } }) } }],
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

    const result = await runHangoutTurn(
      {
        gameId: '11111111-1111-4111-8111-111111111111',
        context: {
          characterId: 'elena',
          characterName: 'Elena',
          characterLore: 'Netrunner.',
          sceneName: 'Rooftop',
          timeOfDay: 'night',
          posture: 'GUARDED',
        },
        playerMessage: 'How are you?',
      },
      { idb, fetchImpl, submitOutcome },
    );

    expect(result.reply).toBe('Not tonight.');
    expect(submitOutcome).toHaveBeenCalledTimes(1);
    const [, sentIntent] = submitOutcome.mock.calls[0];
    expect(sentIntent).toEqual({
      character_id: 'elena',
      familiarity_delta: -2,
      daily_vibe: 'tense',
    });
    expect(JSON.stringify(sentIntent)).not.toContain('sk-never-send-to-server');
    expect(JSON.stringify(sentIntent)).not.toContain('PRIVATE CUSTOM PROMPT');
    const llmBody = JSON.parse((fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0][1].body as string);
    expect(llmBody.messages[0].content).toContain('GLOBAL DEFAULT TONE');
    expect(llmBody.messages[0].content).toContain('PRIVATE CUSTOM PROMPT');
    expect(isHangoutEligible({ dialogueActive: true })).toBe(false);
    expect(isHangoutEligible({ dialogueActive: false, urgentThreadActive: true })).toBe(false);
    expect(isHangoutEligible({ dialogueActive: false })).toBe(true);
  });

  it('persists pending intent on transient server failure and skips sync when ineligible', async () => {
    const idb = new HangoutIdbStore(createMemoryIdbFactory());
    await idb.saveCredential({ apiKey: 'sk-local' });
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ reply: 'See you.', outcome: { daily_vibe: 'calm' } }) } }],
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

    const failSync = vi.fn(async () => {
      throw new Error('network down');
    });
    const res = await runHangoutTurn(
      {
        gameId: '11111111-1111-4111-8111-111111111111',
        context: {
          characterId: 'elena',
          characterName: 'Elena',
          characterLore: 'Netrunner.',
          sceneName: 'Rooftop',
          timeOfDay: 'night',
          posture: 'WARM',
        },
        playerMessage: 'Later.',
      },
      { idb, fetchImpl, submitOutcome: failSync },
    );
    expect(res.syncError).toContain('network down');
    expect(await idb.listPendingIntents()).toHaveLength(1);

    const skipped = await runHangoutTurn(
      {
        gameId: '11111111-1111-4111-8111-111111111111',
        context: {
          characterId: 'elena',
          characterName: 'Elena',
          characterLore: 'Netrunner.',
          sceneName: 'Rooftop',
          timeOfDay: 'night',
          posture: 'WARM',
        },
        playerMessage: 'Wait.',
      },
      { idb, fetchImpl, submitOutcome: failSync, isEligible: () => false },
    );
    expect(skipped.syncError).toContain('authored beat');

    // Replay stored pending intents when runtime recovers
    const okSync = vi.fn(async () => ({
      characterId: 'elena',
      day: 3,
      requested: { dailyVibe: 'calm' as const },
      applied: { dailyVibe: 'calm' as const },
      relationship: { familiarity: 10, dailyVibe: 'calm' },
    }));
    expect(await replayPendingHangoutIntents({ idb, submitOutcome: okSync })).toBe(1);
    expect(await idb.listPendingIntents()).toHaveLength(0);

    // Permanent 409 is discarded during replay; logout halts replay before remaining items
    await idb.savePendingIntent('11111111-1111-4111-8111-111111111111', {
      character_id: 'elena',
      daily_vibe: 'warm',
    });
    const conflictSync = vi.fn(async () => {
      const err = new Error('hangout already recorded today') as Error & { status?: number };
      err.status = 409;
      throw err;
    });
    expect(await replayPendingHangoutIntents({ idb, submitOutcome: conflictSync })).toBe(0);
    expect(await idb.listPendingIntents()).toHaveLength(0);
  });

  it('retries without response_format on HTTP 400 and discards turn after logout invalidation', async () => {
    const idb = new HangoutIdbStore(createMemoryIdbFactory());
    await idb.saveCredential({ apiKey: 'sk-local' });

    let calls = 0;
    const fallbackFetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return new Response(JSON.stringify({ error: { message: 'unsupported' } }), { status: 400 });
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ reply: 'Fallback worked.', outcome: { daily_vibe: 'warm' } }) } }],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const okRes = await runHangoutTurn(
      {
        context: {
          characterId: 'elena',
          characterName: 'Elena',
          characterLore: 'Netrunner.',
          sceneName: 'Bar',
          timeOfDay: 'night',
          posture: 'WARM',
        },
        playerMessage: 'Hey.',
      },
      { idb, fetchImpl: fallbackFetch },
    );
    expect(okRes.reply).toBe('Fallback worked.');
    expect(calls).toBe(2);

    // Logout mid-flight must prevent writing transcript rows
    const logoutFetch = vi.fn(async () => {
      invalidateHangoutSession();
      await idb.clearAll();
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reply: 'Ghost reply' }) } }] }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const discarded = await runHangoutTurn(
      {
        context: {
          characterId: 'elena',
          characterName: 'Elena',
          characterLore: 'Netrunner.',
          sceneName: 'Bar',
          timeOfDay: 'night',
          posture: 'WARM',
        },
        playerMessage: 'Stale message',
      },
      { idb, fetchImpl: logoutFetch },
    );
    expect(discarded.reply).toBe('');
    expect(await idb.listTranscript('elena')).toHaveLength(0);
  });
});
