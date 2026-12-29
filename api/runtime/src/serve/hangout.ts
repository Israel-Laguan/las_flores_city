// api/runtime/src/serve/hangout.ts
// #167 (backend): POST /runtime/games/:gameId/hangout
// Clamps client-submitted AI Hangout deltas (max ±2 familiarity, 0..100 axis bounds) and
// optionally updates dailyVibe from a closed vocabulary. Never mutates status, posture,
// other axes, flags, or endings. Enforces 1 applied hangout per (game, character, day).

import { clampHangoutFamiliarityDelta, isUuid, parseHangoutIntent } from '@las-flores/api-contracts';
import type { Relationship, RelationshipStore, WorldClockRepository } from '../effects/ports.js';
import { RunConflictError, type GameRepository } from '../state/ports.js';
import { fail, ok, type HandlerRequest, type HandlerResponse } from './http.js';

const clampAxis = (n: number): number => Math.min(100, Math.max(0, n));

export type HangoutRelationshipStore = RelationshipStore & {
  get?(gameId: string, characterId: string): Promise<Relationship | null | undefined>;
};

export interface HangoutTxPorts {
  runs: Pick<GameRepository, 'assertPlayable'>;
  clock: Pick<WorldClockRepository, 'get'>;
  relationships: HangoutRelationshipStore;
}

export interface HangoutHandlerDeps {
  games: Pick<GameRepository, 'getGame' | 'assertPlayable'>;
  clock?: Pick<WorldClockRepository, 'get'>;
  relationships?: HangoutRelationshipStore;
  /** Optional transaction wrapper (e.g. withOLTPTransaction + pgWorldPorts) to serialize concurrent requests. */
  runInTransaction?: <T>(fn: (tx: HangoutTxPorts) => Promise<T>) => Promise<T>;
}

async function findRelationship(
  store: HangoutRelationshipStore,
  gameId: string,
  characterId: string,
): Promise<Relationship | undefined> {
  if (store.get) {
    const found = await store.get(gameId, characterId);
    return found ?? undefined;
  }
  const all = await store.listForGame(gameId);
  return all.find((r) => r.characterId === characterId);
}

export const createHangoutOutcomeHandler = (deps: HangoutHandlerDeps) => {
  const directQueues = new Map<string, Promise<unknown>>();
  const runSerialized = <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const prev = directQueues.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.then(() => undefined, () => undefined);
    directQueues.set(key, tail);
    void tail.then(() => {
      if (directQueues.get(key) === tail) directQueues.delete(key);
    });
    return next;
  };

  return async (req: HandlerRequest): Promise<HandlerResponse> => {
    const gameId = req.params?.gameId;
    if (!gameId || !isUuid(gameId)) return fail(400, 'invalid gameId');
    if ((await deps.games.getGame(req.playerId, gameId)) === undefined) return fail(404, 'game not found');

    const parsed = parseHangoutIntent(req.body);
    if (!parsed.ok) {
      return fail(400, parsed.issues[0]?.message ?? 'invalid hangout intent');
    }

    const { intent } = parsed;
    const execute = async (tx: HangoutTxPorts): Promise<HandlerResponse> => {
      // First, so transaction-backed adapters lock the game row before anything is read.
      try {
        await tx.runs.assertPlayable(req.playerId, gameId);
      } catch (err) {
        if (err instanceof RunConflictError) return fail(409, err.code);
        throw err;
      }
      const clock = await tx.clock.get(gameId);
      const rel = await findRelationship(tx.relationships, gameId, intent.character_id);
      if (!rel) return fail(404, 'relationship not found');

      const prevHangout = rel.flags.hangout;
      if (
        typeof prevHangout === 'object' &&
        prevHangout !== null &&
        (prevHangout as { day?: unknown }).day === clock.day
      ) {
        return fail(409, 'hangout already recorded today');
      }

      const requestedDelta = intent.familiarity_delta ?? 0;
      const clampedDelta = clampHangoutFamiliarityDelta(requestedDelta);
      const nextFamiliarity = clampAxis(rel.familiarity + clampedDelta);
      const appliedDelta = nextFamiliarity - rel.familiarity;

      const updated: Relationship = {
        ...rel,
        familiarity: nextFamiliarity,
        dailyVibe: intent.daily_vibe !== undefined ? intent.daily_vibe : rel.dailyVibe,
        lastEncounterDay: clock.day,
        flags: { ...rel.flags, hangout: { day: clock.day } },
      };

      await tx.relationships.put(updated);

      return ok({
        characterId: updated.characterId,
        day: clock.day,
        requested: {
          familiarityDelta: intent.familiarity_delta,
          dailyVibe: intent.daily_vibe,
        },
        applied: {
          familiarityDelta: intent.familiarity_delta !== undefined ? appliedDelta : undefined,
          dailyVibe: intent.daily_vibe,
        },
        relationship: {
          familiarity: updated.familiarity,
          dailyVibe: updated.dailyVibe,
        },
      });
    };

    if (deps.runInTransaction) {
      return deps.runInTransaction(execute);
    }
    if (!deps.clock || !deps.relationships) {
      return fail(500, 'hangout handler misconfigured');
    }
    const { clock, relationships } = deps;
    return runSerialized(`${gameId}\u0000${intent.character_id}`, () => execute({ runs: deps.games, clock, relationships }));
  };
};
