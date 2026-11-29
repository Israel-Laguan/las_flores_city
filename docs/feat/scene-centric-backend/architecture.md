# Architecture — Initial Setup & Target Shape

**Status:** Proposed. This is the buildable form of `proposal.md` — concrete layout,
boundaries, and setup steps. `proposal.md` holds the reasoning; this holds the decisions.

**Scope note.** No table DDL for domain entities (scene, character, look) — those are
settled per-milestone. What is fixed here is the **module layout, the boundaries, the
schema ownership, and the artifact/pointer contract**, because those are expensive to
retrofit and cheap to establish.

---

## 1. Module layout

```
api/
  contracts/           # the only thing both sides may import
    condition/         # condition grammar: type, parser, evaluator
    artifact/          # scene + dialogue artifact schemas, manifest shape
    revision/          # revision pointer format and read/flip interface
    flags/             # flag definition shape (latching vs tracking)

  planning/            # admin-only. LLM-heavy. Writes canon.
    intake/            # scene-shaped and entity-shaped plan proposal
    plan/              # delta lifecycle, approval, versioning
    validate/          # tier 1 shape, tier 2 reference, tier 3 reachability
    edges/             # entity_edges projection
    compile/           # artifact emission, manifest, pointer flip
    canon/             # entity repositories (planning schema)

  runtime/             # player-facing. Read-mostly. No LLM.
    resolve/           # scene resolution, overlay merge, dialogue ladder
    state/             # player state repositories (runtime schema)
    effects/           # effect application, flag setting, stat deltas
    serve/             # HTTP surface: framework-free handlers over the ports; the HTTP mount
                       # (Express today, in server/) lives in the deployable (spikes/SC-S14)
```

**One deployable for now.** Planning and runtime have genuinely different profiles, but two
dockerfiles, two CI pipelines and two config sets are real cost at team-of-one and buy
nothing until traffic or a hard security boundary demands it. The boundary below is what
makes the later split a build-config change rather than a refactor
(`plan-graph-in-postgres.md` §9.4).

## 2. The boundary, and how it is enforced

**Rule:** `planning/` and `runtime/` may not import each other. Both may import
`contracts/`. `contracts/` imports neither.

Enforced by lint, in CI, with a deliberate violation committed as a test fixture during
SC-M1 to prove the rule actually fires. An unenforced architectural rule is a comment.

**`runtime/` dependency budget.** No LLM SDK, no migration tooling, no canon models, no
image pipeline. The premise of the whole architecture is that runtime serves precompiled
artifacts; if its dependency list grows past that, the premise has quietly been abandoned.

## 3. Schema and role ownership

Rung 2 of the separation ladder — same database, separate schemas, separate roles:

| Schema | Owns | Written by | Read by |
|---|---|---|---|
| `planning` | canon entities, `plan_deltas`, `entity_edges`, flag definitions, asset registry | `planning/` | `planning/` |
| `runtime` | player state: flags set, current resolution, pinned cast, progress | `runtime/` | `runtime/` |
| `publish` | compiled artifacts (`publish.artifacts`); from SC-404 also revisions and the active-revision pointer | `planning/` (INSERT, SELECT only: immutable) | `runtime/` (SELECT only) |
| *(existing)* | current `server/` tables, untouched | `server/` | `server/` |

**SC-M1 enforcement scope (grant-proof only):** the `R9` one-writer-per-fact boundary is
proven as a CI/dev grant check, not as a production runtime that actually assumes the
restricted role. Production `runtime/` code still runs on `oltpPool` as the privileged
`las_flores` app role per `AGENTS.md`. Making production transactions actually run as
`runtime` (e.g. `SET LOCAL ROLE runtime` inside `withOLTPTransaction` or a sanctioned pool
exception) is an explicit post-M1 decision — record as debt, do not add `runtimePool` now.

**`publish` is the seam schema (D2, migration 104).** `runtime` may not read `planning`, yet it
must read compiled output, so the compiled output lives in a third schema that exists for
exactly that purpose. Grants, asserted by `publish-artifacts-permissions.test.ts`:
`planning` has INSERT + SELECT (no UPDATE/DELETE/TRUNCATE: artifacts are immutable),
`runtime` has SELECT only, and the table ACL names nobody else (not PUBLIC, not the app
role). Content addressing is enforced by the table itself: a CHECK requires
`artifact_id = sha256(payload)`, and `payload` is TEXT (not JSONB) so the exact hashed bytes
round-trip.

Two DB roles (`runtime`, `planning` — must match `RUNTIME_DATABASE_URL` /
`PLANNING_DATABASE_URL` and SC-106). **The runtime role has no write access to
`planning`, and no read access either.** Runtime gets content exclusively from artifacts,
never from canon tables — that is not a convention, it is a grant.

**Enforcement scope (SC-M1):** the `R9` one-writer-per-fact boundary is proven as a
**CI/dev grant-proof** in SC-106 (role `runtime` denied on `planning`), not as a
production runtime that actually assumes the restricted role. Production `runtime/` code
still runs on `oltpPool` as the privileged `las_flores` app role per `AGENTS.md`; making
production transactions actually run as `runtime` (e.g. `SET LOCAL ROLE runtime` inside
`withOLTPTransaction` or a sanctioned pool exception) is an explicit post-M1 follow-up.

Per R14, every table declares its writer. A table with two writers is the drift pathology
this redesign exists to remove.

**Stepping stone, not destination:** rung 2 holds through SC-M6 so the slice is proven
before infrastructure moves. SC-M7 (`SC-E11`) escalates to rung 3 — dedicated
`postgres-planning` / `postgres-runtime` databases — and `SC-905–SC-908` freeze, archive,
and delete the legacy OLTP/OLAP pair. Until then, new-backend work lands only in the
`planning` / `runtime` schemas and legacy tables stay untouched.

## 4. The planning↔runtime seam

Exactly two things cross:

```mermaid
flowchart LR
  subgraph P["planning/ (schema: planning)"]
    CN[(canon + deltas + edges)] --> CP[compile]
  end
  CP -->|1. publish first| ART[["artifacts<br/>content-addressed<br/>@ revision R"]]
  CP -->|2. flip last| PTR[["revision pointer<br/>active = R"]]
  ART --> RS
  PTR --> RS
  subgraph R["runtime/ (schema: runtime)"]
    RS[resolver] <--> PS[(player state)]
  end
  RS --> CL[client]
```

**An immutable artifact bundle, and a pointer to the active revision.** The only shared
surface is the `publish` schema (§3): planning writes it, runtime reads it with SELECT only.
No other shared tables, no cross-schema foreign keys, no synchronous calls between the two.
(This replaces the earlier "no shared tables" wording: the pointer and the artifacts have to
live somewhere both roles can reach, and a read-only grant on a purpose-built schema keeps
the one-writer-per-fact rule, R9/R14, intact.)

*Status:* artifacts (`publish.artifacts`, SC-402) and the revision pointer (SC-404, migration
105) are implemented.

- **A revision is a bundle** (D1): an immutable manifest `(artifact_type, name) -> artifact_id`
  over a set of artifacts, in `publish.revisions` + `publish.revision_entries`. Creating one is
  inert. There is ONE pointer, `publish.active_revision`, a singleton row (pinned by
  `PRIMARY KEY` + `CHECK`).
- **The flip is compare-and-swap.** The caller must state the revision it believes is active
  (`expectedActive`, `null` = none yet). First flip: `INSERT ... ON CONFLICT DO NOTHING`; later
  flips: `UPDATE ... WHERE revision_id = <expected>`. A mismatch changes nothing and reports
  what is actually active. Of N racing flips exactly one wins (tested on Postgres, 12- and
  20-way). Every flip also appends to `publish.revision_flips` in the same transaction.
- **Rollback is flipping again** to an earlier revision; revisions and artifacts are never
  mutated, so the earlier revision serves byte for byte as before.
- **Publish is atomic.** `publish` writes the artifacts, creates the revision and flips the
  pointer in one transaction; any failure (stale expectation, tampered artifact, an error
  injected between the steps) rolls back all of it.
- **Grants:** runtime has SELECT on revisions, entries and the pointer, and nothing on the flip
  log. Planning has INSERT + SELECT on revisions, entries and flips, and SELECT/INSERT/UPDATE
  (never DELETE) on the pointer.
- **Built (SC-M3 slice):** revision-scoped lookup (SC-502) and `startSession` + client-owned pin
  validation (SC-504, server half). **Not built:** the client that stores the pin, HTTP serving
  (SC-510), scene resolution against player state (SC-503), dialogue artifacts with choices
  (SC-407), effects (SC-506), scene pinning (SC-507).

Two properties follow structurally rather than by discipline:

- **Publish is atomic and reversible.** Artifacts go up first; the pointer flips last;
  rollback is flipping it back. Old revisions are never mutated.
- **Sessions pin to a revision, and the pin is client-owned.** A "session" is the span
  between saves; the server does not see it. At session start the runtime reads the
  `active_revision` pointer once (`startSession`, one statement) and returns the revision ID;
  the client stores it (localStorage) so it survives server outages and reloads, and sends it
  with every request (`X-Revision-Id`, SC-510). localStorage is per device: a lost device also
  loses the unsaved session, so nothing extra is lost, and after a save
  `runtime.game_resolution.revision_id` records the revision the game last used. Every artifact
  lookup is scoped to that ID — never to "current pointer."
  The server keeps no pin table and no timeout: revisions and artifacts are immutable, so
  re-presenting the ID later resolves byte-identically. A pin naming no revision is a typed
  `revision_missing`, never a fallback to the pointer. New sessions pin to whatever is active
  at start; a later flip or rollback affects only sessions started after it, consistent with
  R12. Durable player state (flags, current resolution) is keyed by player AND game
  (`runtime.games` / `game_flags` / `game_resolution`, migration 108).

## 5. Technology decisions

| Decision | Choice | Rationale |
|---|---|---|
| Primary datastore | **Postgres only** | `plan-graph-in-postgres.md` — overlay, diff, traversal and conflict all reachable; diff and conflict are *better* than the graph equivalent |
| Graph store | **Neo4j stays dark** | Already `NEO4J_ENABLED=false` and tolerated absent. Not removed — removal costs days and buys nothing. Seam kept as `getRelevantCanon(query)` |
| Traversal | **Recursive CTEs over a derived `entity_edges` table** | Materialize the edges and traversal is uniform across heterogeneous entity types. Confirm cost in spike SC-S2 |
| Fuzzy matching | **`pg_trgm`** | Solves alias/duplicate detection, which is the near-term need. Contrib extension, no pipeline |
| Semantic retrieval | **deferred** | Structured filters likely beat embeddings at ~194 entities. `pgvector` only on a measurement showing filters failing |
| Artifact storage | **Postgres `publish.artifacts` behind an `ArtifactStore` port; object storage (MinIO/S3) + CDN deferred to SC-M3** | Publishing artifacts and flipping the pointer in one database transaction is what makes publish atomic and testable; scene artifacts are a few hundred bytes to a few KB (`spikes/SC-S13`), so the table is not a size problem. The object-store pattern (migration `076`, `ContentPublishService`) stays the target once the serving benchmark (SC-508) exists; swapping it in means a new `ArtifactStore` adapter, not a compile change (D2). |
| Analytics | **existing Postgres OLAP layer** | Already live: `AdminEventEmitter`, `analyticsQueries.ts`, `LeaderboardWorker`. Emit into it; do not build a parallel emitter |
| Language / typing | **strict TypeScript** | Project convention |

## 6. Cross-cutting invariants

The 14 rules in `lessons-from-current-code.md` §3 apply. The five that shape this
architecture most directly:

| Rule | Architectural consequence |
|---|---|
| **R1** new infra defaults off, correct when absent | Any new dependency ships behind a flag with a defined absent-behaviour |
| **R9** one writer per fact | Enforced by §3's schema/role split, not by review |
| **R10** fail at compile, never fall back silently | The compile step is the gate; runtime fallbacks are explicit ordered chains that emit a signal — **and the signal needs a consumer** |
| **R12** revision-scoped lookups; validate transitions before effects | Structural via §4; `effects/` may not apply an effect it has not validated as reachable |
| **R13** no performance goal without a baseline | The serving benchmark is an SC-M3 deliverable, not an optimization follow-up |

### 6.1 Validation tiers and the issue format

`planning/validate/` and `contracts/` validators share one result shape
(`api/contracts/src/validation/issue.ts`): `{ valid, issues[] }` where each issue is
`{ code, path, message, severity }`. `code` is a stable constant (match on it, never on
`message`); `path` is `role_slots[1].slot_id`-style (`''` = root); `severity` is `error`
(fails), `warning` (surfaced, never blocks) or `hint` (advisory). Validators **return**
issues, collect all of them in one pass, and never throw strings. Composition conflicts
(E3) and later checks (SC-603/SC-405) reuse the format.

| Tier | Checks | Needs other entities? | Where |
|---|---|---|---|
| 1 shape | presence, types, enums, slug/uuid format, in-payload uniqueness | no | `contracts` (`validateScene`, SC-301b) |
| 2 reference | location/dialogue/item/cast/flag slugs resolve | yes | `planning/validate` (SC-604) |
| 3 reachability | the scene graph can actually be traversed | yes | `planning/validate` |

**Tier-1 `SceneDef` codes** (`SCENE_ISSUE_CODES`, `api/contracts/src/scene/validate.ts`):

| Code | Severity | Path | Meaning |
|---|---|---|---|
| `SCENE_NOT_OBJECT` | error | `''` | input is not a plain object |
| `SCENE_FIELD_UNKNOWN` | error | `<key>`, `role_slots[i].<key>` | key not in the contract (a slot may never carry personality/relationship data) |
| `SCENE_FIELD_MISSING` | error | `<key>` | required key absent or `undefined` (use `null` for "none") |
| `SCENE_FIELD_TYPE` | error | `<key>` | wrong JS type (string / array / object) |
| `SCENE_SCHEMA_VERSION_MISMATCH` | error | `schema_version` | differs from `SCENE_SCHEMA_VERSION` |
| `SCENE_SLUG_INVALID` | error | `slug` | not an identifier-valid slug |
| `SCENE_LOCATION_INVALID` | error | `location` | not a UUID of a legacy location row |
| `SCENE_TIME_INVALID` | error | `time` | not `null` / `day` / `sunset` / `night` |
| `SCENE_WEATHER_INVALID` | error | `weather` | not `null` (inherit) or a `WeatherTag` |
| `SCENE_PRIORITY_INVALID` | error | `priority` | not an integer |
| `SCENE_REF_SLUG_INVALID` | error | `items[i]`, `dialogue_refs[i]` | entry is not a valid slug |
| `SCENE_DIALOGUE_REF_DUPLICATE` | warning | `dialogue_refs[i]` | same ref listed twice |
| `SCENE_SLOT_ID_INVALID` | error | `role_slots[i].slot_id` | not an identifier-valid slug |
| `SCENE_SLOT_DUPLICATE` | error | `role_slots[i].slot_id` | repeats an earlier slot's id |
| `SCENE_SLOT_CAST_INVALID` | error | `role_slots[i].cast` | not `null` or a valid character slug |
| `SCENE_SLOT_POSITION_INVALID` | error | `role_slots[i].position` | not `left` / `center` / `right` |
| `SCENE_AVAILABILITY_INVALID` | error | `availability` | not a valid `ConditionExpr` |
| `SCENE_AVAILABILITY_UNKNOWN_FLAG` | warning | `availability` | reads a flag outside `knownFlags` (only when `knownFlags` is given) |

## 7. Initial setup — the concrete steps

Sprint 1 work, in order. Detail and acceptance criteria in `sprint-01.md`.

1. **Create the tree** — `api/{contracts,planning,runtime}` with the subfolders in §1,
   each module a separate tsconfig project so the boundary is a build-level fact.
2. **Wire the lint rule** — no-import between planning and runtime; commit a deliberate
   violation as a fixture; confirm CI fails; remove the violation.
3. **Create schemas and roles** — `planning` and `runtime` schemas, two roles, grants per
   §3. Verify the runtime role cannot read `planning`.
4. **Extend the migration runner** to cover the new schemas, reusing the existing
   migration-log idempotency rather than a parallel mechanism.
5. **Define `contracts/`** — condition grammar type, artifact and manifest schemas,
   revision-pointer interface, flag-definition shape. Types and schemas only; no
   behaviour beyond the condition evaluator.
6. **Add the CI job** — typecheck, lint (including the boundary rule), unit tests across
   all three modules.
7. **Fix D1 and D2** in the current `server/`, with regression tests that fail against the
   old behaviour.

## 8. What is deliberately *not* set up in sprint 1

Building these before the spikes answer is how a solo dev spends a sprint on the wrong
abstraction:

- No `entity_edges` table — its shape depends on SC-S1/SC-S2 outcomes.
- No scene entity — SC-M2, after the condition grammar is real.
- No artifact compile step — SC-M2, after there is a scene to compile.
- No intake changes — SC-M4. The existing `FILL_TARGETS` path keeps running untouched.
- No asset or activity tables — SC-M6, and the activity/asset review answers still have
  four open decisions (`brief-activity-and-assets.md` §6 review notes).

## 9. Open architectural decisions

Carried from `proposal.md` §8 and the activity/assets review. Each has a milestone by
which it must be settled.

| # | Decision | Settle by |
|---|---|---|
| A1 | File-canonical (YAML) vs. DB-canonical content — and whether existing content is imported or ages out | SC-M4 |
| A2 | Scene pinning: per visit, per time-block, or re-resolve every entry. **Recommended: pin per visit; to be settled at SC-507.** Not resolved. | SC-M3 |
| A3 | ~~Precedence rule for exclusive scene properties on overlay conflict — and whether equal priority warns or fails~~ — **resolved**: equal priority on an exclusive property fails the compile (SC-304; `spikes/SC-S13-flag-gated-overlays.md`); otherwise the higher priority wins | SC-M2 |
| A4 | Approval granularity: whole-plan or partial | SC-M4 |
| A5 | Regeneration vs. hand-edit merge rule | SC-M4 |
| A6 | ~~Weather source — where the live value comes from~~ — **resolved**: compiled snapshot of `districts.weather` at revision R (default) + `scene.weather` (author override, wins when set), resolved by the caller from the **pinned artifact** before `buildBackgroundHints` (`spikes/SC-S5-weather-source.md`). Runtime never reads `districts` live; if a revision-scoped read model replaces the snapshot, its contract MUST be added to §4. | SC-M2 |
| A7 | `asset_fallback` signal consumer | SC-M6 |
| A8 | Whether `dialogue_bias` and `look_hint` survive R7 (no field without a reader) | SC-M6 |

A3 is **resolved**: **equal priority on an exclusive property fails the compile** (implemented
in SC-304), because equal priority means nondeterminism and a warning on nondeterminism is
a bug that ships.
