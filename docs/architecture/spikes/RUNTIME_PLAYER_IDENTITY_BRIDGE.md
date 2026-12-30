# Spike: runtime player identity bridge (follow-up to #165 / #169 SC-510)

**Status:** option A implemented (SC-E9 P0a: `db/migrations/oltp/010_legacy_user_map.sql`, `PgPlayerIdentityBridge`); the `/runtime` mount is now on by default. Unrun against a real DB; clock mapping and the other follow-ups below remain open. Time-box: 1 day. Output: a decision + a 1-page ADR, then a small implementation PR.

## Problem
The `/runtime/*` mount (`server/src/routes/runtimeRoutes.ts`) receives `req.userId` from the legacy `authMiddleware`.
In the baseline DB, `runtime.games.player_id` references `identity.players(player_id)` (FK in `db/migrations/oltp/005_runtime.sql`; table in `004_identity.sql`), so a raw legacy `users.id` violates the FK on `POST /runtime/games`.

**Now:** `PgPlayerIdentityBridge` (option A below) maps `users.id` to an `identity.players` row through `identity.legacy_user_map`, minting one on first use (advisory-locked, so concurrent first calls cannot orphan rows). The mount is **on by default**; set `RUNTIME_HTTP_ENABLED=false` to unmount it.
The tables exist in both databases: baseline migrations `004`/`010`/`013` in `db/`, and legacy migration `111_identity_bridge.sql` for the `las_flores` DB, which has no `identity` schema otherwise (without it every `/runtime` request would 500).

## Questions to answer
1. Is passkey auth (`identity.passkeys`) landing soon enough that a bridge would be throwaway?
2. If a bridge is needed: which of these?
   - **A. Mapping table** `identity.legacy_user_map(user_id, player_id)`; lazily mint a player (handle `u_<short id>`, matches `^[a-z0-9_-]{3,24}$`) on first runtime call. Explicit, reversible; needs a migration and a `runtime` INSERT grant.
   - **B. Deterministic UUID v5** of `users.id`, inserted into `identity.players` on first use. No new table, but `handle` is NOT NULL and unique, so it also needs a handle rule: derive `p_<first 10 hex of the uuid>` and retry with a longer prefix on a unique-violation. The derivation is permanent and invisible in the schema.
   - **C. Issue a new JWT** whose subject is the `player_id` (the runtime API gets its own auth middleware). Cleanest long term; largest change.
3. Handle generation must be value-safe: never embed email/username/real name. `schemaGuard` only checks column names, so this needs its own validation in the bridge (e.g. test that generated handles match `^p_[0-9a-f]+$`).

## Recommendation to test in the spike
Option A behind a small `resolvePlayerId(userId)` port in `server/`, so C can replace it later without touching `api/runtime` handlers (they only see an opaque `playerId`).

## Other follow-ups found during #165/#169
- **Clock mapping and tick callers:** decided and built. An exhausted day (0 remaining) is 48 blocks used, and only `POST /player/sleep` runs the daily tick. See "Runs" in [SCENE_CENTRIC_BACKEND.md](../SCENE_CENTRIC_BACKEND.md).
- **Thread owner:** `runtime.story_threads` has no character column; inbox events fall back to `metadata.characterId`, then the thread id. Add a column or standardise the metadata key.
- **dailyVibe decay:** decided and built. The number is the `vibe` meter (`flags.meters.vibe`) and fades by 10 a day; the `daily_vibe` label does not decay.
- **Integration coverage:** the Pg tick test lives in `server/tests/integration/db-baseline.test.ts`; it has not been run against a real DB yet.
