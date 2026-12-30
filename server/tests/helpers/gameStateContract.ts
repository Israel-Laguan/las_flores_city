import { describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  ActiveRunExistsError,
  GameNotFoundError,
  TIME_LIMIT_ENDING,
  type RunEnding,
  type GameFlagRepository,
  type GameRepository,
  type ResolutionRepository,
} from '@las-flores/api-runtime';

/**
 * Shared behavioural contract for runtime player state (SC-501): games, write-once flags and the
 * per-game resolution row. Run against the in-memory repositories (unit), the Postgres adapters
 * over the app pool, and the same adapters over a connection logged in as the `runtime` role.
 *
 * Isolation: every case creates its own players (random UUIDs; there is no users-table FK) and
 * games, so suites never collide with each other or with real data. `cleanup(playerIds)` removes
 * this suite's rows (the runtime role cannot DELETE flags, so Postgres suites clean up through
 * the owner connection); it is called with every player id the contract created.
 */
export interface GameStateContext {
  games: GameRepository;
  flags: GameFlagRepository;
  resolutions: ResolutionRepository;
}

export function gameStateContract(
  name: string,
  make: () => GameStateContext,
  opts: { cleanup?: (playerIds: string[]) => Promise<void> } = {},
): void {
  describe(`Game state contract: ${name}`, () => {
    let ctx: GameStateContext;
    const players: string[] = [];
    const newPlayer = (): string => {
      const id = randomUUID();
      players.push(id);
      return id;
    };
    /** Ends the player's current run and starts the next one. */
    const nextRun = async (playerId: string, gameId: string): Promise<{ gameId: string }> => {
      await ctx.games.abandonRun(playerId, gameId);
      return ctx.games.startGame(playerId);
    };
    const ART_1 = 'a'.repeat(64);
    const ART_2 = 'b'.repeat(64);

    beforeEach(() => {
      ctx = make();
    });

    // Runs after every test so a failing case still cleans up.
    afterEach(async () => {
      const ids = players.splice(0);
      if (ids.length) await opts.cleanup?.(ids);
    });

    test('startGame generates a distinct server-side id per call and getGame reads it back', async () => {
      const p = newPlayer();
      const a = await ctx.games.startGame(p);
      const b = await nextRun(p, a.gameId);
      expect(a.gameId).not.toBe(b.gameId);
      const game = await ctx.games.getGame(p, a.gameId);
      expect(game?.gameId).toBe(a.gameId);
      expect(game?.playerId).toBe(p);
    });

    test('unknown game / wrong player: getGame is undefined, flags empty, resolution undefined', async () => {
      const p = newPlayer();
      const other = newPlayer();
      const { gameId } = await ctx.games.startGame(p);
      expect(await ctx.games.getGame(p, randomUUID())).toBeUndefined();
      expect(await ctx.games.getGame(other, gameId)).toBeUndefined();
      expect((await ctx.flags.getTrueFlags(other, gameId)).size).toBe(0);
      expect((await ctx.flags.getTrueFlags(p, randomUUID())).size).toBe(0);
      expect(await ctx.resolutions.get(other, gameId)).toBeUndefined();
      expect(await ctx.resolutions.get(p, gameId)).toBeUndefined();
    });

    test('setFlag then getTrueFlags returns exactly the flags set', async () => {
      const p = newPlayer();
      const { gameId } = await ctx.games.startGame(p);
      expect(await ctx.flags.setFlag(p, gameId, 'met_vera')).toBe('set');
      expect(await ctx.flags.setFlag(p, gameId, 'took_deal')).toBe('set');
      expect([...(await ctx.flags.getTrueFlags(p, gameId))].sort()).toEqual(['met_vera', 'took_deal']);
    });

    test('flags are isolated per game: the same slug set in game A is not set in game B', async () => {
      const p = newPlayer();
      const a = await ctx.games.startGame(p);
      const b = await nextRun(p, a.gameId);
      await ctx.flags.setFlag(p, a.gameId, 'met_vera');
      expect((await ctx.flags.getTrueFlags(p, b.gameId)).size).toBe(0);
      expect(await ctx.flags.setFlag(p, b.gameId, 'met_vera')).toBe('set');
    });

    test('flags are isolated per player', async () => {
      const p1 = newPlayer();
      const p2 = newPlayer();
      const g1 = await ctx.games.startGame(p1);
      const g2 = await ctx.games.startGame(p2);
      await ctx.flags.setFlag(p1, g1.gameId, 'met_vera');
      expect((await ctx.flags.getTrueFlags(p2, g2.gameId)).size).toBe(0);
      // p2 cannot read or write p1's game by guessing its id
      expect((await ctx.flags.getTrueFlags(p2, g1.gameId)).size).toBe(0);
      await expect(ctx.flags.setFlag(p2, g1.gameId, 'sneaky')).rejects.toBeInstanceOf(GameNotFoundError);
      expect([...(await ctx.flags.getTrueFlags(p1, g1.gameId))]).toEqual(['met_vera']);
    });

    test('setting a flag twice reports already_set and the flag stays set (silent no-op)', async () => {
      const p = newPlayer();
      const { gameId } = await ctx.games.startGame(p);
      expect(await ctx.flags.setFlag(p, gameId, 'met_vera')).toBe('set');
      expect(await ctx.flags.setFlag(p, gameId, 'met_vera')).toBe('already_set');
      expect([...(await ctx.flags.getTrueFlags(p, gameId))]).toEqual(['met_vera']);
    });

    test('flags are permanent: the repository exposes no way to unset one', () => {
      const methods = new Set([...Object.getOwnPropertyNames(Object.getPrototypeOf(ctx.flags)), ...Object.keys(ctx.flags)]);
      for (const m of methods) expect(m).not.toMatch(/clear|unset|delete|remove|reset|update/i);
    });

    test('a new game for the same player starts empty while the old game keeps its flags', async () => {
      const p = newPlayer();
      const old = await ctx.games.startGame(p);
      await ctx.flags.setFlag(p, old.gameId, 'met_vera');
      const fresh = await nextRun(p, old.gameId);
      expect((await ctx.flags.getTrueFlags(p, fresh.gameId)).size).toBe(0);
      expect([...(await ctx.flags.getTrueFlags(p, old.gameId))]).toEqual(['met_vera']);
    });

    test('setFlag on an unknown game rejects with GameNotFoundError and writes nothing', async () => {
      const p = newPlayer();
      const ghost = randomUUID();
      await expect(ctx.flags.setFlag(p, ghost, 'met_vera')).rejects.toBeInstanceOf(GameNotFoundError);
      expect((await ctx.flags.getTrueFlags(p, ghost)).size).toBe(0);
    });

    test.each(['', '1bad', 'has space', 'semi;colon', 'x'.repeat(257)])('an invalid slug %j is rejected', async (slug) => {
      const p = newPlayer();
      const { gameId } = await ctx.games.startGame(p);
      await expect(ctx.flags.setFlag(p, gameId, slug)).rejects.toBeDefined();
      expect((await ctx.flags.getTrueFlags(p, gameId)).size).toBe(0);
    });

    test('Object.prototype-looking slugs are ordinary flags', async () => {
      const p = newPlayer();
      const { gameId } = await ctx.games.startGame(p);
      expect(await ctx.flags.setFlag(p, gameId, 'constructor')).toBe('set');
      expect(await ctx.flags.setFlag(p, gameId, '__proto__')).toBe('set');
      expect([...(await ctx.flags.getTrueFlags(p, gameId))].sort()).toEqual(['__proto__', 'constructor']);
    });

    test('concurrent setFlag of the same flag yields exactly one set and N-1 already_set', async () => {
      const p = newPlayer();
      const { gameId } = await ctx.games.startGame(p);
      const results = await Promise.all(Array.from({ length: 12 }, () => ctx.flags.setFlag(p, gameId, 'race_flag')));
      expect(results.filter((r) => r === 'set')).toHaveLength(1);
      expect(results.filter((r) => r === 'already_set')).toHaveLength(11);
      expect([...(await ctx.flags.getTrueFlags(p, gameId))]).toEqual(['race_flag']);
    });

    test('resolution: upsert stores scene, artifact_id and revision_id; a second upsert replaces it', async () => {
      const p = newPlayer();
      const { gameId } = await ctx.games.startGame(p);
      const rev1 = randomUUID();
      const rev2 = randomUUID();
      await ctx.resolutions.upsert({ playerId: p, gameId, sceneSlug: 'lobby', artifactId: ART_1, revisionId: rev1 });
      const first = await ctx.resolutions.get(p, gameId);
      expect(first).toMatchObject({ playerId: p, gameId, sceneSlug: 'lobby', artifactId: ART_1, revisionId: rev1 });
      expect(first?.resolvedAt).toBeInstanceOf(Date);
      await ctx.resolutions.upsert({ playerId: p, gameId, sceneSlug: 'rooftop', artifactId: ART_2, revisionId: rev2 });
      expect(await ctx.resolutions.get(p, gameId)).toMatchObject({ sceneSlug: 'rooftop', artifactId: ART_2, revisionId: rev2 });
    });

    test('resolution is per game: two games of one player hold independent rows', async () => {
      const p = newPlayer();
      const a = await ctx.games.startGame(p);
      await ctx.resolutions.upsert({ playerId: p, gameId: a.gameId, sceneSlug: 'lobby', artifactId: ART_1, revisionId: randomUUID() });
      const b = await nextRun(p, a.gameId);
      expect(await ctx.resolutions.get(p, b.gameId)).toBeUndefined();
    });

    test('resolution upsert on an unknown game rejects with GameNotFoundError', async () => {
      const p = newPlayer();
      await expect(
        ctx.resolutions.upsert({ playerId: p, gameId: randomUUID(), sceneSlug: 'lobby', artifactId: ART_1, revisionId: randomUUID() }),
      ).rejects.toBeInstanceOf(GameNotFoundError);
    });

    test('a malformed (non-UUID) id is treated as an unknown game: reads miss, writes throw', async () => {
      const p = newPlayer();
      const { gameId } = await ctx.games.startGame(p);
      expect(await ctx.games.getGame(p, 'not-a-uuid')).toBeUndefined();
      expect(await ctx.games.getGame('not-a-uuid', gameId)).toBeUndefined();
      expect((await ctx.flags.getTrueFlags(p, 'not-a-uuid')).size).toBe(0);
      expect((await ctx.flags.getTrueFlags('not-a-uuid', gameId)).size).toBe(0);
      expect(await ctx.resolutions.get(p, 'not-a-uuid')).toBeUndefined();
      expect(await ctx.resolutions.get('not-a-uuid', gameId)).toBeUndefined();
      await expect(ctx.flags.setFlag(p, 'not-a-uuid', 'met_vera')).rejects.toBeInstanceOf(GameNotFoundError);
      await expect(ctx.flags.setFlag('not-a-uuid', gameId, 'met_vera')).rejects.toBeInstanceOf(GameNotFoundError);
      await expect(
        ctx.resolutions.upsert({ playerId: p, gameId: 'not-a-uuid', sceneSlug: 'lobby', artifactId: ART_1, revisionId: randomUUID() }),
      ).rejects.toBeInstanceOf(GameNotFoundError);
      await expect(
        ctx.resolutions.upsert({ playerId: 'not-a-uuid', gameId, sceneSlug: 'lobby', artifactId: ART_1, revisionId: randomUUID() }),
      ).rejects.toBeInstanceOf(GameNotFoundError);
      expect((await ctx.flags.getTrueFlags(p, gameId)).size).toBe(0);
      expect(await ctx.resolutions.get(p, gameId)).toBeUndefined();
    });

    test('an unreferenced (missing) revision id is accepted: no foreign key, no fallback to the pointer', async () => {
      const p = newPlayer();
      const { gameId } = await ctx.games.startGame(p);
      const missing = randomUUID();
      await ctx.resolutions.upsert({ playerId: p, gameId, sceneSlug: 'lobby', artifactId: ART_1, revisionId: missing });
      expect((await ctx.resolutions.get(p, gameId))?.revisionId).toBe(missing);
    });

    const LOVER: RunEnding = { heroine: 'camila_santander', endingId: 'camila_santander_lover', kind: 'romance' };
    const CANON_FLAG = 'canon_camila_santander_committed';
    /** A new run that has reached `ending`. */
    const endedRun = async (playerId: string, ending = LOVER): Promise<string> => {
      const { gameId } = await ctx.games.startGame(playerId);
      await ctx.games.recordEnding(playerId, gameId, ending);
      return gameId;
    };

    test('a second active run is refused, also when two starts race', async () => {
      const p = newPlayer();
      const results = await Promise.allSettled([ctx.games.startGame(p), ctx.games.startGame(p), ctx.games.startGame(p)]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(ActiveRunExistsError);
      expect(await ctx.games.listRuns(p)).toHaveLength(1);
    });

    test('active run and run list are per player; a new run has defaults', async () => {
      const p = newPlayer();
      const other = newPlayer();
      expect(await ctx.games.getActiveRun(p)).toBeUndefined();
      const a = await ctx.games.startGame(p);
      const b = await nextRun(p, a.gameId);
      expect(await ctx.games.getActiveRun(p)).toMatchObject({ gameId: b.gameId, status: 'active', protagonist: 'default', ending: null, endedAt: null, canon: false });
      expect((await ctx.games.listRuns(p)).map((r) => [r.gameId, r.status])).toEqual([[b.gameId, 'active'], [a.gameId, 'abandoned']]);
      expect(await ctx.games.getActiveRun(other)).toBeUndefined();
      expect(await ctx.games.listRuns(other)).toEqual([]);
    });

    test('completing needs an ending; it is atomic with canon and safe to retry', async () => {
      const p = newPlayer();
      const { gameId } = await ctx.games.startGame(p);
      await expect(ctx.games.completeRun(p, gameId, false)).rejects.toMatchObject({ code: 'ending_not_reached' });
      await ctx.games.recordEnding(p, gameId, LOVER);
      const done = await ctx.games.completeRun(p, gameId, true);
      expect(done).toMatchObject({ status: 'completed', canon: true, ending: LOVER });
      expect(await ctx.games.completeRun(p, gameId, true)).toEqual(done);
      await expect(ctx.games.completeRun(p, gameId, false)).rejects.toMatchObject({ code: 'run_ended' });
      await expect(ctx.games.abandonRun(p, gameId)).rejects.toMatchObject({ code: 'run_ended' });
      expect(await ctx.games.getGame(p, gameId)).toEqual(done);
    });

    test('simultaneous opposite canon choices: exactly one wins', async () => {
      const p = newPlayer();
      const gameId = await endedRun(p);
      const results = await Promise.allSettled([ctx.games.completeRun(p, gameId, true), ctx.games.completeRun(p, gameId, false)]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    });

    test('duplicate canon is refused and leaves the run open to "keep open"', async () => {
      const p = newPlayer();
      await ctx.games.completeRun(p, await endedRun(p), true);
      const again = await endedRun(p);
      await expect(ctx.games.completeRun(p, again, true)).rejects.toMatchObject({ code: expect.stringMatching(/^(heroine|protagonist)_has_canon$/) });
      expect((await ctx.games.getGame(p, again))?.status).toBe('active');
      expect(await ctx.games.completeRun(p, again, false)).toMatchObject({ status: 'completed', canon: false });
      // Another heroine, same protagonist.
      const other = await endedRun(p, { ...LOVER, heroine: 'someone_else', endingId: 'someone_else_lover' });
      await expect(ctx.games.completeRun(p, other, true)).rejects.toMatchObject({ code: 'protagonist_has_canon' });
      // Canon is per player.
      const p2 = newPlayer();
      expect((await ctx.games.completeRun(p2, await endedRun(p2), true)).canon).toBe(true);
    });

    test('only a romance can be locked; the first ending recorded stands', async () => {
      const p = newPlayer();
      const gameId = await endedRun(p, { ...LOVER, endingId: 'camila_santander_friend', kind: 'friend' });
      await ctx.games.recordEnding(p, gameId, LOVER);
      await expect(ctx.games.completeRun(p, gameId, true)).rejects.toMatchObject({ code: 'canon_requires_romance' });
      expect((await ctx.games.completeRun(p, gameId, false)).ending?.kind).toBe('friend');
    });

    test('assertPlayable and scene pins refuse a run that reached its ending or was abandoned', async () => {
      const p = newPlayer();
      const pin = (gameId: string) => ({ playerId: p, gameId, sceneSlug: 'lobby', artifactId: ART_1, revisionId: randomUUID() });
      const { gameId } = await ctx.games.startGame(p);
      await ctx.games.assertPlayable(p, gameId);
      await ctx.games.recordEnding(p, gameId, LOVER);
      await expect(ctx.games.assertPlayable(p, gameId)).rejects.toMatchObject({ code: 'run_ending_reached' });
      await expect(ctx.resolutions.upsert(pin(gameId))).rejects.toMatchObject({ code: 'run_ending_reached' });
      await ctx.games.abandonRun(p, gameId);
      expect((await ctx.games.abandonRun(p, gameId)).status).toBe('abandoned');
      await expect(ctx.games.assertPlayable(p, gameId)).rejects.toMatchObject({ code: 'run_ended' });
      await expect(ctx.resolutions.pinIfUnpinned?.(pin(gameId))).rejects.toMatchObject({ code: 'run_ended' });
      expect(await ctx.resolutions.get(p, gameId)).toBeUndefined();
    });

    test('the day limit ends a run once, without canon, and never replaces an ending', async () => {
      const p = newPlayer();
      const { gameId } = await ctx.games.startGame(p);
      expect((await ctx.games.getGame(p, gameId))?.status).toBe('active');
      expect(await ctx.games.endByTimeLimit(p, gameId)).toBe(true);
      expect(await ctx.games.endByTimeLimit(p, gameId)).toBe(false);
      const over = await ctx.games.getGame(p, gameId);
      expect(over).toMatchObject({ status: 'completed', canon: false, ending: TIME_LIMIT_ENDING });
      expect(over?.endedAt).not.toBeNull();
      await expect(ctx.games.assertPlayable(p, gameId)).rejects.toMatchObject({ code: 'run_ended' });
      await expect(ctx.games.completeRun(p, gameId, true)).rejects.toMatchObject({ code: 'run_ended' });

      const romance = await endedRun(p);
      expect(await ctx.games.endByTimeLimit(p, romance)).toBe(false);
      expect(await ctx.games.getGame(p, romance)).toMatchObject({ status: 'active', ending: LOVER });
    });

    test('another player cannot settle or play a run', async () => {
      const p = newPlayer();
      const other = newPlayer();
      const gameId = await endedRun(p);
      for (const attempt of [
        () => ctx.games.completeRun(other, gameId, true), () => ctx.games.abandonRun(other, gameId), () => ctx.games.assertPlayable(other, gameId),
      ]) await expect(attempt()).rejects.toBeInstanceOf(GameNotFoundError);
      expect(await ctx.games.getGame(p, gameId)).toMatchObject({ status: 'active', canon: false });
      const open = (await nextRun(p, gameId)).gameId;
      await ctx.games.endByTimeLimit(other, open).catch((e) => expect(e).toBeInstanceOf(GameNotFoundError));
      expect((await ctx.games.getGame(p, open))?.status).toBe('active');
    });

    test('canon flags appear only in later runs of the same player', async () => {
      const p = newPlayer();
      const earlier = await ctx.games.startGame(p);
      await ctx.games.abandonRun(p, earlier.gameId);
      const canon = await endedRun(p);
      await ctx.games.completeRun(p, canon, true);
      const later = await ctx.games.startGame(p);
      const flags = async (id: string) => [...(await ctx.flags.getTrueFlags(p, id))];
      expect([await flags(earlier.gameId), await flags(canon), await flags(later.gameId)]).toEqual([[], [], [CANON_FLAG]]);
      await ctx.games.abandonRun(p, later.gameId);
      expect(await flags(later.gameId)).toEqual([CANON_FLAG]);
      const p2 = newPlayer();
      expect((await ctx.flags.getTrueFlags(p2, (await ctx.games.startGame(p2)).gameId)).size).toBe(0);
    });

    test('a run kept open adds no canon flag, and the canon_ prefix cannot be written', async () => {
      const p = newPlayer();
      await ctx.games.completeRun(p, await endedRun(p), false);
      const { gameId } = await ctx.games.startGame(p);
      await expect(ctx.flags.setFlag(p, gameId, CANON_FLAG)).rejects.toThrow(/reserved/);
      expect((await ctx.flags.getTrueFlags(p, gameId)).size).toBe(0);
    });
  });
}
