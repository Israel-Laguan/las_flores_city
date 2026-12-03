import { getSanitizedPostureCue } from './postureCues';
import {
  HANGOUT_MAX_FAMILIARITY_DELTA,
  HANGOUT_VIBES,
  type HangoutContext,
  type HangoutTranscriptEntry,
} from './types';

export interface BuiltHangoutPrompt {
  system: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
}

/**
 * Builds a privacy-preserving local hangout prompt from read-only lore,
 * scene/mood/time-of-day, sanitized posture cues (no raw numeric stats),
 * optional IndexedDB custom prompt override, and recent local transcript turns.
 */
export function buildHangoutPrompt(
  ctx: HangoutContext,
  opts: {
    playerMessage: string;
    customInstructions?: string;
    recentTranscript?: HangoutTranscriptEntry[];
  },
): BuiltHangoutPrompt {
  const cue = getSanitizedPostureCue(ctx.posture);
  const custom = opts.customInstructions?.trim();

  const systemParts = [
    `You are roleplaying ${ctx.characterName} in Las Flores 2077 during an optional hangout.`,
    `Character Lore: ${ctx.characterLore.trim()}`,
    `Scene: ${ctx.sceneName} (${ctx.timeOfDay}${ctx.mood ? `, mood: ${ctx.mood}` : ''}).`,
    `Current Dynamic (${cue.label}): ${cue.narrativeCue}`,
    `Boundary Rule: ${cue.boundaryRule}`,
    'NEVER mention numeric stats, scores, flags, or game mechanics.',
    `Respond ONLY with valid JSON: {"reply":"<in-character reply>","outcome":{"familiarity_delta":<-${HANGOUT_MAX_FAMILIARITY_DELTA}..${HANGOUT_MAX_FAMILIARITY_DELTA} integer>,"daily_vibe":"<${HANGOUT_VIBES.join('|')}>"}}.`,
  ];

  if (custom) {
    systemParts.push(`Player Style Note (local only): ${custom}`);
  }

  const system = systemParts.join('\n');
  const history = (opts.recentTranscript ?? []).slice(-6).map((entry) => ({
    role: (entry.role === 'player' ? 'user' : 'assistant') as 'user' | 'assistant',
    content:
      entry.role === 'npc'
        ? JSON.stringify({
            reply: entry.text,
            outcome: entry.vibe ? { daily_vibe: entry.vibe } : {},
          })
        : entry.text,
  }));

  return {
    system,
    messages: [
      { role: 'system', content: system },
      ...history,
      { role: 'user', content: opts.playerMessage.trim() },
    ],
  };
}
