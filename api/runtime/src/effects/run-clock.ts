// api/runtime/src/effects/run-clock.ts
// How the clock ends a run. Both functions are part of a gameplay write: call them after assertPlayable, under the same
// lock. `lastDay` undefined means runs have no time limit.
import type { GameRepository } from '../state/ports.js';
import type { WorldClock, WorldClockRepository, WorldPorts } from './ports.js';
import { remainingBlocks, sleep, spendTime } from './tick.js';

export const LAST_RUN_DAY = 30;

/** Completes the run when its last day has no time left. Call it last: an ending the same action recorded stands. */
export async function endIfLastDayIsOver(
  runs: Pick<GameRepository, 'endByTimeLimit'>, clock: Pick<WorldClockRepository, 'get'>,
  playerId: string, gameId: string, lastDay: number | undefined,
): Promise<boolean> {
  if (lastDay === undefined) return false;
  const now = await clock.get(gameId);
  return now.day >= lastDay && remainingBlocks(now) === 0 && runs.endByTimeLimit(playerId, gameId);
}

/** Sleep: the next day starts, unless this was the last one. Then the run ends and nothing of the next day happens. */
export async function sleepInRun(
  ports: { runs: Pick<GameRepository, 'endByTimeLimit'>; world: WorldPorts },
  playerId: string, gameId: string, lastDay?: number,
): Promise<{ clock: WorldClock; runEnded: boolean }> {
  const { runs, world } = ports;
  const now = await world.clock.get(gameId);
  if (lastDay === undefined || now.day < lastDay) return { clock: (await sleep(world, gameId)).clock, runEnded: false };
  await spendTime(world, gameId, remainingBlocks(now));
  return { clock: await world.clock.get(gameId), runEnded: await endIfLastDayIsOver(runs, world.clock, playerId, gameId, lastDay) };
}
