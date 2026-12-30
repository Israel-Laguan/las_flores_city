# Scene-Centric Backend (`api/` + `@las-flores/db`)

> **Status:** Active architecture reference. SC-M1 (Foundation & Flags) and SC-M2 (Scene model, composition, compile, atomic revision flip, personality pools) are **complete**. SC-M3 is in progress.
> **Active Roadmap & Issues:** Tracked in GitHub Issues [#164](https://github.com/Israel-Laguan/las_flores_city/issues/164) (`@las-flores/db` baseline), [#165](https://github.com/Israel-Laguan/las_flores_city/issues/165) (World Tick & inbox), [#166](https://github.com/Israel-Laguan/las_flores_city/issues/166) (Event Cards & Ending Codex), [#167](https://github.com/Israel-Laguan/las_flores_city/issues/167) (AI Hangout Mode), [#169](https://github.com/Israel-Laguan/las_flores_city/issues/169) (SC-M3 HTTP & dialogue artifacts), [#170](https://github.com/Israel-Laguan/las_flores_city/issues/170) (SC-M4/M5 intake & checkers), [#171](https://github.com/Israel-Laguan/las_flores_city/issues/171) (SC-M6 activity/look & retirement).

## 1. Thesis

The scene-centric backend replaces the character-first authoring model with **scenes** as the unit of composition, built in `api/` alongside the legacy `server/` until each old component's retirement condition is met:

- **Planning (`api/planning`)** owns authoring, validation, composition (`composeScene`), and compilation into immutable, content-addressed artifacts.
- **Runtime (`api/runtime`)** owns revision-scoped artifact lookup, player state (`runtime.games`, `runtime.game_flags`, `runtime.game_resolution`), and deterministic resolution.
- **Contracts (`api/contracts`)** is the shared leaf module holding pure Zod/TS types, condition evaluation, and merge logic.

## 2. Module Layout & Enforced Boundaries

```text
api/
├── contracts/    # Leaf module: schemas, condition grammar, scene/dialogue types (imports neither)
├── planning/     # Imports contracts/ only; DB-free (persistence injected)
└── runtime/      # Imports contracts/ only; DB-free (persistence injected)
```

- **ESLint boundary rule** (`api/eslint.boundary.cjs`): forbids `planning/` ↔ `runtime/` imports. Both may import `contracts/`; `contracts/` imports neither.
- **Database & Role Separation**:
  - `planning.*` and `runtime.*` schemas live in Postgres with separate roles; `runtime` cannot read or write `planning.*` (enforced by negative permission tests).
  - `@las-flores/db` (`db/`, [#164](https://github.com/Israel-Laguan/las_flores_city/issues/164)) owns the planning/runtime Postgres adapters (`db/src/planning`, `db/src/runtime`) and re-exports the existing `@las-flores/infra` pools (no new pools); legacy `server/` adapters remain until it is retired. `api/*` must not import `@las-flores/db` or `server/` (lint-enforced).
  - Fresh-database baseline lives in `db/migrations/{oltp,olap}` (roles `owner`/`migrator`/`planning`/`runtime`; schemas `planning`, `publish`, `runtime`, `identity`) and is applied by `npm run migrate --workspace=db [oltp|olap|both]`, independent of the legacy `server/` runner. Role passwords come from `PLANNING_DB_PASSWORD` / `RUNTIME_DB_PASSWORD`, never from SQL.
  - `identity.*` is zero-PII (pseudonymous `players`, `passkeys`, linked `patreon_entitlements`); `db/src/schemaGuard.ts` fails on PII-like identity columns or `ai_key*`/`*prompt*` columns anywhere.
  - `runtime.relationships|story_threads|commitments|inbox_events|discovered_endings` back Selective Simulation (`db/src/runtime/PgSimulationRepositories.ts`). Legacy routes use the same relationships, see "Runs".
  - SC-315 importer: `npm run import:content --workspace=db [contentDir] [--dry-run]` validates every character, scene, district and district-location file first (R1; dialogues, overlays and missions are out of scope), then upserts `planning.characters|locations|districts` by content hash (R2, one-way). Vanished sources are retired, never deleted. Scenes land in `planning.locations` (SC-S12); ambient SceneDefs are not generated yet.

## 3. Planning ↔ Runtime Seam

1. `compile-scenes` compiles base `SceneDef` + `SceneOverlay` layers + `PersonalityPool`s into **content-addressed artifacts** (lowercase hex SHA-256 IDs).
2. Unchanged entities are skipped via `content_hash` idempotency (`upsertIfChanged`).
3. An atomic **revision pointer** (`PgRevisionRepository`) flips compare-and-swap to publish a revision; rollback is a re-flip.
4. **Client-owned session pin**: clients receive a `revisionId` on session start and pass `X-Revision-Id` on runtime requests so mid-session pointer flips never break active play.

### Runs (finite playthroughs)

A row in `runtime.games` is one run: `active`, then `completed` or `abandoned`, with at most one active run per player.

- **Ending.** The dialogue choice that sets a flag listed in `api/runtime/src/state/run-endings.ts` records the ending on the run in the same transaction. The run stays `active` but refuses gameplay writes until `POST /runtime/games/:gameId/complete { canon }` (or `/abandon`). The client never names an ending. Only Camila Santander is listed so far.
- **Clock.** `runtime.games.current_day` / `time_blocks` is the only game clock, for legacy actions too. It counts blocks used today, 0–48; the API and the client count blocks remaining, and `remainingBlocks` (`api/runtime/src/effects/tick.ts`) is the conversion, with `RUN_CLOCK_JOIN` as its SQL form. Server code goes through `server/src/database/repositories/RunClock.ts`: `lockRun` first, then `spendRunTime` or `sleepRun`. `player_states.time_blocks` / `current_day` are frozen: they only start the first run of a player who has none.
- **Location.** `runtime.games.location_id` (a scene id) is where the player is, for legacy actions too, and goes through the same file: `lockRun` returns it and `setRunLocation` changes it. NULL means the player has not moved in this run: every run starts at `START_LOCATION_ID`. A finished run keeps its last place. `player_states.current_location_id` is frozen like the legacy clock.
- **Money.** Credits (`runtime.games.credits`, 100 for a new run, below zero allowed for rent) and gig reputation (`runtime.reputations`) belong to the run. Gold credits, vault and shop items belong to the account. `PlayerStateRepository.write.currency.ts` changes balances and is the only writer of the ledger: `bank_transactions.game_id` names the run of a credits row and is NULL for gold. Dialogue rewards are claimed through `tryClaimReward`: credits once per run, gold once per account. A finished run refuses credits, while gold purchases and PayPal deposits still work; the action that ends a run is still paid. `player_states.credits` and `user_reputations` are frozen.
- **Relationships.** One row per run and character in `runtime.relationships`, for legacy routes and runtime dialogue alike, named by character slug. Friendship, romance, bond and vibe are in `flags.meters`, numeric memories in `flags.memory`. The server reads and changes them through `server/src/database/repositories/RelationshipRepository.ts`, which maps character ids to slugs and applies changes with the same `applyRelationshipDeltas` as runtime dialogue. Each night slept takes its share of neglect (`api/runtime/src/effects/decay.ts`); there is no decay worker. `user_relationships` is frozen.
- **Messages.** A run has one thread per character in `runtime.message_threads`; a new run starts with an empty phone. Marking a thread as read is allowed after the run has ended. `player_sms_threads` is frozen. (`runtime.inbox_events` is something else: what the daily tick has to tell the player.)
- **Story.** Alignment, story beat, state and stats are columns of `runtime.games`; flags are rows of `runtime.game_flags`. Legacy routes and runtime dialogue share them: the server reads them through `RUN_CLOCK_JOIN` and writes them through `PlayerStateRepository`, runtime dialogue through `DialogueProgressRepository` and `GameFlagRepository`. A flag is set for the rest of the run: `false` in `flag_set` does nothing. A new run starts neutral, at `prologue` (stored as NULL), with nothing set. The same columns of `player_states`, and `state`, `stats` and `story_beat` of `runtime.game_dialogue_progress`, are frozen. Migration 120 did not copy old ending flags, because players could once set flags themselves; it left out the flags that close those ending scenes too, so the scenes can be played again. A listed ending reached in a legacy dialogue does not end the run yet.
- **Days.** An action that costs more than is left today is refused; only sleep starts the next day. The trip to a sleep location is always possible and costs at most what is left. `POST /player/sleep { day }` names the day being ended, so a repeated or parallel request charges rent once.
- **Last day.** On day 30 the run is completed by sleeping or by spending the last block, with the ending `time_limit`: no heroine, never canon, no rent and nothing of day 31. The action that takes the last block finishes first, and a romance ending it records wins. Off until `RUN_DAY_LIMIT_ENABLED=true`, which waits for runtime dialogue to replace the legacy routes.
- **Copying legacy state.** Each step copies its part once, in its migration, and records it in `runtime.legacy_copies` in the same transaction. The legacy columns are kept.
- **Write guard.** Every gameplay write calls `GameRepository.assertPlayable` first, inside its transaction: it locks the run and answers 409 `run_ending_reached` / `run_ended`. New write endpoints must do the same.
- **Canon.** Chosen once, on completion, for romance endings only; one run per heroine and one per protagonist (always `default` for now), enforced by partial unique indexes.
- **Canon flags.** `canon_<heroine>_committed` is derived in `getTrueFlags` from canon runs that ended earlier and is never stored. Content may test it; the `canon_` prefix cannot be declared or set.
- **Global save.** Not a store: it is the player's completed runs (`GET /runtime/games`).

## 4. Core Invariants (R1–R14)

1. **R1 — Stage before migrate**: Validate YAML/contracts before any DB mutation.
2. **R2 — One-way canon import**: `content/` → `planning.*` is one-way; no write-back.
3. **R3 — Enforced module boundary**: `planning` and `runtime` never import each other.
4. **R4 — Separate schemas & roles**: `runtime` role has zero access to `planning.*`.
5. **R5 — Content-addressed artifacts**: Artifacts are immutable and keyed by SHA-256 hash.
6. **R6 — Atomic revision flip**: Publishing and rollback are single-transaction pointer flips.
7. **R7 — Client-pinned sessions**: Active sessions pin to a revision ID.
8. **R8 — Pure domain logic**: `api/contracts`, `api/planning`, `api/runtime` are DB-free; Postgres adapters are injected.
9. **R9 — One writer per fact**: Each table/schema has a single owning writer.
10. **R10 — Fail compile on dangling refs**: Missing locations, cast slugs, or equal-priority exclusive conflicts fail compilation.
11. **R11 — Validate choices before effects**: Submitted choices must be reachable from the current node before applying effects.
12. **R12 — Revision-scoped lookup**: Runtime never queries unpinned/latest chunks.
13. **R13 — Measure before optimizing**: Performance claims require committed benchmark harnesses.
14. **R14 — Graceful degradation**: Missing optional features (e.g., Neo4j, weather overrides) fall back deterministically.

## 5. Completed Spike Verdicts (SC-S1 – SC-S14)

Harnesses live in `server/scripts/spikes/`.

| Spike | Question | Verdict |
|---|---|---|
| **SC-S1** | Project `entity_edges` from existing content? | **Yes** — natural projection from characters/dialogues/locations; `mission_scene` needs a structured mission field (`SC-700`). |
| **SC-S2** | Recursive-CTE reachability cost? | **Fast** — 0.82 ms (1×) → 6.85 ms (10×); `requires_flag` edges must retain `choice_id`. |
| **SC-S3** | Overlay view with `ADD` + `MODIFY`? | **Works**, but naive `jsonb \|\|` fails on arrays; requires array-aware merge (`SC-702`). |
| **SC-S4** | `pg_trgm` alias detection vs `ILIKE`? | **Viable** as tier-2 duplicate hint (`SC-706`). |
| **SC-S5** | Where does live weather come from? | **Compile-time snapshot**: `scene.weather` overrides `districts.weather` (default `clear`); never read live at runtime. |
| **SC-S6** | Dialogue serving baseline? | **Committed harness** (`npm run spike:serving-baseline --workspace=server`). |
| **SC-S7** | Commit SC-S1–S4 & S6 spike harnesses? | **Complete** (follow-up chore) — harnesses committed under `server/scripts/spikes/`. |
| **SC-S8** | Knowledge-ledger shape (`knows_fact`)? | **Hybrid**: explicit `fact_refs` for blocking tier-3 checks + cheap-model hints. |
| **SC-S9** | Inventory-ledger shape (`has_item`)? | **Per-character/location edges** with `acquired \| consumed \| lost` lifecycle. |
| **SC-S10** | Cheap-model time-vs-prose check? | **Hint-only**; deterministic TB-cost linter (`SC-1006`) is the blocking check. |
| **SC-S11** | Commit SC-S8–S10 harnesses? | **Pending** (follow-up chore) — tracks committing knowledge/inventory/time fixtures under `server/scripts/spikes/`. |
| **SC-S12** | `content/scenes` vs new Scene model? | **Option (b)**: `content/scenes` remain `planning.locations`; situational data seeds `<folder>__ambient` `SceneDef`s. |
| **SC-S13** | When are flag-gated overlays applied? | **Hybrid**: fold constant-TRUE prefix at compile time; evaluate flag-gated layers at runtime. |
| **SC-S14** | Smallest runtime HTTP surface? | **3 endpoints** (`POST /runtime/sessions`, `POST /runtime/games`, `GET /runtime/games/:gameId/scenes/:slug`) in `api/runtime/src/serve/` (`SC-510`). |
