// api/runtime/src/serve/endings.ts
// #166: GET /runtime/endings -> player-scoped Ending Codex (discovered_endings across replays).
import type { DiscoveredEndingRepository } from '../state/ports.js';
import { ok, type HandlerRequest, type HandlerResponse } from './http.js';

export const createEndingsHandler = (deps: { endings: Pick<DiscoveredEndingRepository, 'list'> }) =>
  async (req: HandlerRequest): Promise<HandlerResponse> => ok({ endings: await deps.endings.list(req.playerId) });
