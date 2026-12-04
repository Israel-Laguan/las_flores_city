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
- **Clock mapping:** tick `timeBlocks` is *elapsed* in the day (0..47); legacy `player_states.time_blocks` is *remaining* (48 = 08:00). For remaining values 1..48, `elapsed = 48 - remaining`. A remaining value of 0 is an exhausted day, not a valid runtime time-of-day: the spike must decide whether to roll it to the next day at elapsed 0, and when to apply the resulting daily tick effects, or defer conversion until legacy rollover. Do not bridge this case until that policy and the single source of truth are decided.
- **Tick callers:** `advanceTime` / `sleep` have no HTTP or event caller yet. Decide which endpoint/event drives them and run each tick inside `withOLTPTransaction` using `pgWorldPorts((t, p) => client.query(t, p))`.
- **Thread owner:** `runtime.story_threads` has no character column; inbox events fall back to `metadata.characterId`, then the thread id. Add a column or standardise the metadata key.
- **dailyVibe decay:** legacy decayed a numeric vibe; the new column is a label. Define the label ladder or drop it.
- **Integration coverage:** the Pg tick test lives in `server/tests/integration/db-baseline.test.ts`; it has not been run against a real DB yet.
