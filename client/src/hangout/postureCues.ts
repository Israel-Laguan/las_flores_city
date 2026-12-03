export interface PostureCue {
  label: string;
  narrativeCue: string;
  boundaryRule: string;
}

const POSTURE_CUES: Record<string, PostureCue> = {
  WARM: {
    label: 'Warm',
    narrativeCue: 'Comfortable and open; shares casual banter without rushing.',
    boundaryRule: 'Keep progression grounded; do not jump straight to a life-changing confession.',
  },
  GUARDED: {
    label: 'Guarded',
    narrativeCue: 'Polite but cautious; keeps personal details close to the chest.',
    boundaryRule: 'Do not offer sudden intimacy or unconditional trust.',
  },
  VOLATILE_ROMANCE: {
    label: 'Charged',
    narrativeCue: 'High-voltage chemistry mixed with unresolved friction.',
    boundaryRule: 'Do not resolve core conflict in one hangout; tension stays alive.',
  },
  RECONCILIATORY: {
    label: 'Testing the Water',
    narrativeCue: 'Willing to talk again after friction, watching for sincerity.',
    boundaryRule: 'Acknowledge past hurt; do not erase tension with instant forgiveness.',
  },
  DISTANCED: {
    label: 'Distant',
    narrativeCue: 'Keeps physical and emotional space; answers are brief.',
    boundaryRule: 'Respect distance; avoid overly affectionate or eager responses.',
  },
  BROKEN: {
    label: 'Estranged',
    narrativeCue: 'Trust has fractured; conversation is terse and strictly bounded.',
    boundaryRule: 'HARD BOUNDARY: Do not forgive, reconcile, or accept romantic advances.',
  },
  ENDED: {
    label: 'Closed',
    narrativeCue: 'The relationship has ended; interaction is cool and final.',
    boundaryRule: 'HARD BOUNDARY: Refuse romantic or status-changing progression.',
  },
  NEUTRAL: {
    label: 'Measured',
    narrativeCue: 'Still getting a read on the player; observant and grounded.',
    boundaryRule: 'Stay natural and proportionate to an acquaintance.',
  },
};

/**
 * Maps a coarse posture enum to sanitized narrative cues (never exposing numeric axes).
 */
export function getSanitizedPostureCue(posture: string): PostureCue {
  const key = posture.trim().toUpperCase();
  return POSTURE_CUES[key] ?? POSTURE_CUES.NEUTRAL;
}

/**
 * Optional AI Hangout is strictly available between authored beats
 * (never during an active authored dialogue or interrupting StoryThread).
 */
export function isHangoutEligible(opts: {
  dialogueActive: boolean;
  urgentThreadActive?: boolean;
}): boolean {
  return !opts.dialogueActive && !opts.urgentThreadActive;
}
