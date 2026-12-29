// SC-510: runs of the authenticated player. A run is finite: active -> completed | abandoned, one active at a time.
import { isUuid } from '@las-flores/api-contracts';
import { ActiveRunExistsError, GameNotFoundError, RunConflictError, type Game, type GameRepository } from '../state/ports.js';
import { fail, ok, type HandlerRequest, type HandlerResponse } from './http.js';

/** What the client sees of a run. */
const runView = ({ playerId: _playerId, ...run }: Game) => run;

/** POST /runtime/games: 409 while another run is active. */
export const createGameHandler = (deps: { games: Pick<GameRepository, 'startGame'> }) =>
  async (req: HandlerRequest): Promise<HandlerResponse> => {
    try {
      return ok(await deps.games.startGame(req.playerId), 201);
    } catch (err) {
      if (err instanceof ActiveRunExistsError) return fail(409, 'active_run_exists');
      throw err;
    }
  };

/** GET /runtime/games: every run, newest first. */
export const createListGamesHandler = (deps: { games: Pick<GameRepository, 'listRuns'> }) =>
  async (req: HandlerRequest): Promise<HandlerResponse> => ok({ runs: (await deps.games.listRuns(req.playerId)).map(runView) });

/** GET /runtime/games/active: `run` is null when there is none. */
export const createActiveGameHandler = (deps: { games: Pick<GameRepository, 'getActiveRun'> }) =>
  async (req: HandlerRequest): Promise<HandlerResponse> => {
    const run = await deps.games.getActiveRun(req.playerId);
    return ok({ run: run ? runView(run) : null });
  };

const settle = async (req: HandlerRequest, end: (gameId: string) => Promise<Game>): Promise<HandlerResponse> => {
  const gameId = req.params?.gameId;
  if (!gameId || !isUuid(gameId)) return fail(400, 'invalid gameId');
  try {
    return ok({ run: runView(await end(gameId)) });
  } catch (err) {
    if (err instanceof GameNotFoundError) return fail(404, 'game not found');
    if (err instanceof RunConflictError) return fail(409, err.code);
    throw err;
  }
};

/** POST /runtime/games/:gameId/complete { canon }: the ending itself comes from the run, never from the body. */
export const createCompleteGameHandler = (deps: { games: Pick<GameRepository, 'completeRun'> }) =>
  async (req: HandlerRequest): Promise<HandlerResponse> => {
    const canon = req.body?.canon;
    if (typeof canon !== 'boolean') return fail(400, 'canon must be a boolean');
    return settle(req, (gameId) => deps.games.completeRun(req.playerId, gameId, canon));
  };

/** POST /runtime/games/:gameId/abandon */
export const createAbandonGameHandler = (deps: { games: Pick<GameRepository, 'abandonRun'> }) =>
  async (req: HandlerRequest): Promise<HandlerResponse> => settle(req, (gameId) => deps.games.abandonRun(req.playerId, gameId));
