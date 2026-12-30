// api/runtime/src/state/run-endings.ts
// Which game flags prove that a run reached its ending. The flags are write-once and only the server sets them, while
// applying a validated dialogue choice, so holding one is proof; a client cannot claim an ending.
//
// Phase 1 of finite runs: a hand-kept list with one heroine. Published endings (contracts/ending) replace it once they
// have a producer. server/tests/unit/runEndings.test.ts checks every entry against the shipped content.
// Peter van der Meer Jr. is 14: he must never be listed here.
import type { EndingKind } from '@las-flores/api-contracts';

export interface RunEnding {
  /** Character slug; null when the run ended without anyone. */
  heroine: string | null;
  endingId: string;
  kind: EndingKind | 'time_limit';
}

/** The ending of a run whose last day is over. It is never a romance, so it can never be canon. */
export const TIME_LIMIT_ENDING: RunEnding = { heroine: null, endingId: 'time_limit', kind: 'time_limit' };

export const RUN_ENDING_FLAGS: Readonly<Record<string, RunEnding>> = {
  camila_santander_ending_lover: { heroine: 'camila_santander', endingId: 'camila_santander_lover', kind: 'romance' },
};

/** The ending these flags prove, if any. */
export function runEndingFor(flags: ReadonlySet<string>): RunEnding | undefined {
  return Object.entries(RUN_ENDING_FLAGS).find(([flag]) => flags.has(flag))?.[1];
}
