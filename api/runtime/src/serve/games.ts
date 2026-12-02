// SC-510: POST /runtime/games -> new game for the authenticated player.
import type { GameRepository } from '../state/ports.js';
import { ok, type HandlerRequest, type HandlerResponse } from './http.js';

export const createGameHandler = (deps: { games: Pick<GameRepository, 'startGame'> }) =>
  async (req: HandlerRequest): Promise<HandlerResponse> => ok(await deps.games.startGame(req.playerId), 201);
