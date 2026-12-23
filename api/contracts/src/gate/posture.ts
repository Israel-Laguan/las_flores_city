// Posture derived from relationship axes and status. Ported from shared/src/relationshipPostures.ts because
// contracts is a leaf module; server/tests/unit/posture.parity.test.ts keeps the two equal until legacy is retired.
import type { RelationshipAxis } from './relationship-gate.js';

type PostureInput = Pick<Record<RelationshipAxis, number>, 'trust' | 'familiarity' | 'alignment' | 'tension'> & { status: string };

export function derivePosture({ trust, familiarity, alignment, tension, status }: PostureInput): string {
  const s = status.toUpperCase();
  if (s === 'ROMANTIC' || s === 'PARTNER') return trust < 30 && tension >= 50 ? 'VOLATILE_ROMANCE' : 'WARM';
  if (s === 'ENDED') return 'BROKEN';
  if (s === 'DISTANCED') return 'DISTANT';
  if (tension >= 60 && alignment < -20) return 'CONFRONTATIONAL';
  if (tension >= 60 && familiarity < 30) return 'GUARDED';
  if (trust >= 40 && familiarity >= 50 && tension < 40) return 'WARM';
  if (trust < 20 && familiarity < 30) return 'DISTANT';
  if (trust >= 30 && familiarity >= 20 && tension >= 40) return 'GUARDED';
  return 'CURIOUS';
}
