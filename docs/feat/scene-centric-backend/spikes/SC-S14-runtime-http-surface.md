# SC-S14 — What is the smallest runtime HTTP surface that lets the existing client start a session, keep the pin, and play one hand-authored scene, and which process hosts it while `server/` is being retired?

**Box:** 0.5 day · **Actual:** ~1.5 hours (code read, no harness) · **Date:** 2026-11-03
**Feeds:** SC-503, SC-504, SC-505, SC-506, SC-507, SC-508, SC-306/307 serving, SC-M3 exit
criteria 1-3; `DB-PACKAGE-and-api-migration.md` item E. Sprint 4 opening spike (review of #150).

## Question

The SC-M3 slice merged in #150 (SC-502 lookup, SC-501 player state, SC-504 server half of the
pin) is library code plus Postgres adapters plus contract tests. SC-M3's first exit criterion is
"a hand-authored scene slice is playable end to end in the existing client", and the second
("a session pins to a revision and is unaffected by a later flip") is proven at server-contract
level only. Neither can be met without an HTTP surface, and where that surface lives is not
settled: `architecture.md` §1 puts it in `api/runtime/serve/` inside "one deployable", but the
only deployable is `server/`, which the db-package decision says new long-lived code must not
land in.

Three smaller open points from the #150 post-merge check are answered here too, because they
fall out of the same reading: revision retention under a client-owned pin, the client half of
the pin, and whether A2 (scene pinning) blocks the surface.

## What was run

Commands 1–7 are self-contained, read-only repo checks run from the repo root on
`docs/sprint-03-close-and-sprint-04` (`da48e406`, main at `a7c09c36`). Command 8 is an
environment-specific spot check against a locally running Podman container
(`las-flores-postgres-oltp`) and is excluded from the repo-only reproducibility claim.

```bash
# 1. Does anything outside tests and the adapters call the runtime slice?
grep -rlnE 'RevisionScopedLookup|startSession|requirePinnedRevision|PgRevisionReader|PgArtifactReader|PgGameStateRepositories|@las-flores/api-runtime' \
  server/src admin/src client/src --include=*.ts --include=*.tsx | grep -v '^server/src/runtime/'
# 2. Is anything in the runtime serve/ and effects/ folders?
find api/runtime/src/serve api/runtime/src/effects -type f
# 3. Does the client know about revisions?
grep -rciE 'revision' client/src --include='*.ts' --include='*.tsx' | awk -F: '$2>0'
# 4. Which artifact kinds does compile emit?
grep -rhoE "buildArtifactRecord\('[a-z_]+'|artifact_type: '[a-z_]+'" api/planning/src/compile/*.ts | grep -v test | sort -u
# 5. Does the new backend model a dialogue choice anywhere?
grep -rliE 'choice' api/*/src | grep -v test
# 6. What may api/runtime depend on today?
jq -c .dependencies api/runtime/package.json
# 7. Can any role delete a revision, artifact or player-state row?
grep -nE 'GRANT .*DELETE' server/src/database/migrations/10[4-8]_*.sql
# 8. Dev-DB volume
podman exec las-flores-postgres-oltp psql -U las_flores -d las_flores -Atc \
  "select count(*) from publish.revisions; select count(*) from publish.artifacts; select count(*) from runtime.games"
```

Read by hand: `api/runtime/src/session/pin.ts`, `api/runtime/src/resolve/lookup.ts`,
`api/runtime/src/state/ports.ts`, `api/runtime/src/resolve/scene.ts`,
`api/contracts/src/scene/scene-def.ts`, `server/src/runtime/Pg*.ts`, migrations 104, 105 and
108, `server/src/routes/gameRoutes.ts`, `server/src/middleware/auth.ts`,
`client/src/utils/api.ts`, `architecture.md` §1, §4, §9, `roadmap.md` SC-M3 and §4,
`backlog.md` SC-E4/SC-E5.

## Raw results

```
1. (no output, exit 1)                      -> zero non-test callers
2. api/runtime/src/serve/.gitkeep
   api/runtime/src/effects/.gitkeep         -> both empty
3. (no output)                              -> the client never mentions a revision
4. artifact_type: 'scene'
   buildArtifactRecord('character_pools'
   buildArtifactRecord('personality_pool'   -> no 'dialogue' artifact is compiled
5. api/planning/src/edges/flag-tracking.ts  -> only hit: provenance of flag reads projected
                                               from legacy content; no runtime choice model
6. {"@las-flores/api-contracts":"0.1.0"}    -> no HTTP framework, no pg
7. (no output)                              -> no role holds DELETE on publish.* or runtime.*
8. 0 / 0 / 0                                -> integration tests leave nothing behind
```

Other facts from the hand read:

- `publish.revision_entries.artifact_id` has a foreign key to `publish.artifacts` with no
  cascade (105), and `runtime.game_resolution.revision_id` deliberately has no foreign key
  "because no revision GC exists" (108).
- `runtime.game_flags` is write-once by grant: `runtime` has SELECT + INSERT only (108).
- `runtime.game_resolution` stores `(scene_slug, artifact_id, revision_id)` per game (108),
  so after a save the server does hold the revision a game last resolved against.
- `SceneDef` carries `slot_lines` (text, no choices) and `dialogue_refs` (slugs of legacy
  dialogue trees). SC-405 already reports those refs as UNVERIFIED because legacy dialogues
  have no slug. Backlog SC-402: "Other artifact kinds are later"; no story schedules them.
- `api/runtime/src/session/pin.ts:2` and `architecture.md:161` say the localStorage pin
  "survives outages and a dead laptop". localStorage is per browser profile on one device.
- Player HTTP auth today: `authMiddleware` (`server/src/middleware/auth.ts`) reads a JWT from
  the `jwt_session` HttpOnly cookie (or a Bearer header) and sets `req.userId` (the legacy
  `users.id`). The client calls everything through `/api`, proxied to `server/` on :3000.
- The existing client plays content through `GET /location/:id`, `POST /dialogue/start`,
  `GET /dialogue/active` and the choose endpoint. It has no code path for a new-backend scene.

## Answer

**It depends. The surface itself is small, but it cannot make SC-M3's criteria 1 and 3 true
on its own, because the new backend has no dialogue with choices to serve.**

### The smallest surface: three endpoints

| Endpoint | Calls | Returns | Typed failures |
|---|---|---|---|
| `POST /runtime/sessions` | `startSession` | `{ revisionId, flippedAt }`; the client stores `revisionId` | `no_active_revision` → 503 |
| `POST /runtime/games` | `GameRepository.startGame(playerId)` | `{ gameId }` | none |
| `GET /runtime/games/:gameId/scenes/:slug` | `GameRepository.getGame`, `requirePinnedRevision`, `RevisionScopedLookup.getScene`, `resolvePlayerScene` with `flagsForGame` | `PlayerScene` plus `district_weather` | unknown game → 404 (checked first: `getTrueFlags` returns an empty set for an unknown game instead of failing), `revision_missing` → 409 (client starts a new session), `artifact_not_in_revision` → 404, `artifact_missing` / `artifact_corrupt` → 500 (R10: never a fallback) |

The pin travels as a request header (`X-Revision-Id`) on every request after the session
starts, as `pin.ts` already assumes. `playerId` comes from the existing `authMiddleware`
(`req.userId`) for the slice; the long-term identity is the db-package open question and
does not change these handlers, because `runtime.games.player_id` has no foreign key.

Slot lines and pool lines need no endpoint of their own: slot lines arrive inside the
resolved scene, and `resolveCharacterLineAt` can run inside the scene handler for each cast
slot. A separate line endpoint is only worth adding if the client asks for lines lazily.

### Where it lives: handlers in `api/runtime`, the mount in the one deployable

- **Handlers** go in `api/runtime/src/serve/` as plain functions over the existing ports
  (`(deps, request) → { status, body }`). They stay DB-free and framework-free, get the same
  in-memory plus Postgres contract tests as everything else in #150, and keep `api/runtime`'s
  dependency list at `api-contracts` only, inside the architecture §2 budget.
- **The Express mount** is about 30 lines in `server/` (`gameRoutes.ts`, under
  `/runtime`), wiring `authMiddleware` and the existing `Pg*` adapters. This is glue, not
  long-lived logic, so it does not break the db-package rule. When `server/` is retired, the
  mount moves to whatever process replaces it (item E names that process), and the adapters
  move to `db/` as already decided. Nothing in the handlers changes either time.
- Rejected: a new deployable now (architecture §1: "one deployable for now"), and adding
  Express to `api/runtime` (couples the domain package to a framework for no gain).

### Why the surface is not enough for SC-M3

- **Criterion 1 (playable end to end):** the existing client plays dialogue trees with
  choices. A new-backend scene has `slot_lines` (lines, no choices) and `dialogue_refs`
  pointing at legacy trees by a slug the legacy trees do not have. Serving those refs means
  reading legacy, non-revision-scoped content, which breaks R12.
- **Criterion 3 (an unreachable choice is rejected with no effect applied):** SC-505 has no
  choice graph to validate against, and SC-506 has no effects to apply. Both assume a
  `dialogue` artifact that no story produces. `publish.revision_entries` already allows
  `'dialogue'` in its CHECK (105), so the storage side is ready; the compile side is missing.
- **Criterion 2 (pinned session unaffected by a flip):** fully provable once the three
  endpoints and the client's pin storage exist.
- **Criterion 4 (p50/p95):** SC-508 measures the `GET …/scenes/:slug` endpoint against the
  SC-S6 legacy baseline (p50 ≈ 25 ms, p95 ≈ 35-39 ms).

### The three side questions

- **Retention under a client-owned pin: app-role grants block deletion, but owner policy is still needed for production.**
  Neither `planning` nor `runtime` holds DELETE on `publish.*` (7), revision entries hold a
  non-cascading foreign key to artifacts, and nothing is deployed (db-package decision 1), with 0
  revisions in the dev DB (8). However, the table-owning migration role (`las_flores`) still owns
  these tables and can delete rows (and is a superuser in dev), so production provisioning still
  needs an explicit owner/retention policy once the `db/` role model separates owner and app roles.
  A rolled-back revision keeps serving to sessions pinned to it, which is
  the designed R12 behaviour (`architecture.md` §4). **One real risk appears with SC-506:**
  flags are write-once by grant, so a session pinned to a bad revision that was rolled back
  can set flags that can never be removed except by a new game. SC-506 has to decide whether
  effects refuse to apply under a revision that is no longer active, or accept that risk in
  writing. Garbage collection only becomes a question once something is deployed; it then
  needs a migration anyway (app-role grants and the foreign key both block it).
- **The client half of the pin** is the client side of the three endpoints: call
  `POST /runtime/sessions` at session start, keep `revisionId` in localStorage, send it as
  `X-Revision-Id`, and on 409 `revision_missing` start a new session. The "dead laptop" wording
  is wrong: localStorage survives server outages and reloads, not a lost device. A lost device
  also loses the unsaved session, so nothing extra is lost. After a save,
  `game_resolution.revision_id` is the server's record of the revision the game last used.
- **A2 does not block the surface.** The scene endpoint re-resolves on every request, which is
  one of A2's options. `runtime.game_resolution` stores only the game's current resolution (one row
  keyed by `(player_id, game_id)` with `(scene_slug, artifact_id, revision_id)`), not a per-visit
  history, so "pin per visit" (the recommendation) may require a new visit/progress key or table in
  SC-507 once A2 is decided.

## What it changes

Approved 2026-11-03 and applied to `backlog.md`, `architecture.md` §1/§4, `roadmap.md` SC-M3,
the db-package issue (item E) and `pin.ts`:

- **New SC-510 (S/M): runtime HTTP surface.** The three endpoints above: handlers in
  `api/runtime/src/serve/` with in-memory and Postgres contract tests, the Express mount in
  `server/src/routes/gameRoutes.ts` under `/runtime`, and the error-to-status table above.
  Depends on SC-502 and SC-504 (both done). Unblocks SC-503's caller, SC-508 and the client
  half of SC-504.
- **New SC-407 (L): compile dialogue into `dialogue` artifacts with choices.** Nodes, choices,
  conditions and effects in a revision-scoped artifact, so `dialogue_refs` resolve inside a
  revision. Without it SC-M3 criteria 1 and 3 cannot be met, and the roadmap §4 kill condition
  for the old dialogue path ("all shipped content compiled into the new artifact form") has no
  story. It needs a source: either SC-315 widens to import dialogue trees, or SC-601's
  scene-shaped intake authors them. That choice belongs to the SC-315 design (Sprint 4 item 3).
- **SC-503:** the backlog says "Blocked: SC-502", but SC-502 is done. Ready once SC-510 exists.
  Its caller is the scene handler.
- **SC-504:** the client half becomes "store the pin from `POST /runtime/sessions`, send
  `X-Revision-Id`, start a new session on 409". It depends on SC-510.
- **SC-505, SC-506:** also blocked on SC-407. SC-506 gains the acceptance point on effects
  under a rolled-back revision (see Retention).
- **SC-507:** unchanged dependency on A2; schema needs resolution once A2 is decided (per-visit pinning may require re-keying `runtime.game_resolution` or adding a visit/progress table).
- **SC-508:** measures `GET /runtime/games/:gameId/scenes/:slug` against SC-S6.
- **SC-306/307 "serving not built":** covered by SC-510 (lines inside the resolved scene).
- **`architecture.md`:** §1 adds that `serve/` holds framework-free handlers and the HTTP
  mount lives in the deployable. §4 drops "and a dead laptop" and notes that
  `game_resolution.revision_id` records the revision a saved game last used.
  `pin.ts:2` gets the same wording fix.
- **`DB-PACKAGE-and-api-migration.md` item E:** the decommission inventory must name the
  process that takes over the `/runtime` mount from `server/`.
- **SC-M3 exit:** criteria 2 and 4 are reachable with SC-510 plus the client half of SC-504.
  Criteria 1 and 3 additionally need SC-407.
