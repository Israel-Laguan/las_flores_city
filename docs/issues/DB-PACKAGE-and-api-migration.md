# New `db` package, fresh databases, and retiring `server/`

> **Status:** Direction decided 2026-10-12. Scheduling is chosen at the sprint-03 retro;
> SC-315 (importer, already in Sprint 4) depends on it.
> **Owner:** platform
> **Origin:** review of the sprint-03 Group F work (2026-10-07), which added new Postgres code to
> `server/` even though `server/` is going to be deleted. Extended 2026-10-12 with the
> decisions below.

## Decisions (2026-10-12)

| # | Question | Decision |
|---|---|---|
| 1 | Data that must survive? | **None.** This is exploration and has never been deployed. Only test data exists, so fresh databases from zero are cheap and there is no ETL. |
| 2 | Player identity | A **thin identity layer on the server**: player name, an internal id, and the decisions the player made on the platform. **Never PII**, and never the player's AI prompts, AI keys or AI modifications; those stay in the player's browser (IndexedDB). |
| 3 | OLAP | **In scope.** Event analysis needs it. |
| 4 | The legacy databases and `server/` | **Decommissioned** when `api/` and the scene-centric backend are finished. |

Decision 4 changes what "decouple" means. `api/` already imports nothing from `server/`, so it is
ready for `server/` to be deleted. There is no reason to engineer the two apart for the long term,
and no reason to copy shared vocabulary (such as `validateWeatherTag`) just to cut an import: the
parity tests exist because copies drift.

## Problem

`server/` is the deprecation target, but it still owns everything persistence-shaped:

- the pools (`oltpPool`, `queryOLAP`, `contentPool`) and `withOLTPTransaction`
- the migration runner (`server/src/database/migrate.ts`), 108 SQL migrations and
  `migration-targets.json`, plus content migration
- the Postgres adapters for the `api/` ports

`api/planning` is DB-free by an ESLint-enforced boundary, so every new adapter (SC-314, SC-402,
SC-404, SC-501) landed in `server/`. New long-lived code keeps accumulating in the module that is
going away.

What the code looks like today (measured 2026-10-12):

| Fact | Value |
|---|---|
| Migrations before the new backend / for it (095-108) | 94 / 14 |
| Foreign keys from `planning`, `publish` or `runtime` tables to legacy tables | **0** |
| Legacy tables the new backend reads (`server/src/planning/PgContentLookup.ts`) | 2: `scenes JOIN districts`, and `characters` |
| `server/` files importing `api/` | 12: ten are new-backend Pg adapters, two are content files using `validateWeatherTag` |
| `api/` files importing `server/` | 0 (comments only) |

## Proposal

A root-level workspace, **`db/`** (`@las-flores/db`), that is the single owner of database concerns,
plus **new databases created from zero**.

1. **Fresh OLTP and OLAP databases** in the existing Postgres cluster, under new names. The legacy
   databases are untouched until decommissioning.
2. **Baseline migrations**: the 14 new-backend migrations (095-108) rebased into a clean baseline.
   The 94 legacy migrations do not come along.
3. **A proper role model**: owner, migrator, `planning`, `runtime`. This retires the "production
   runs as the privileged `las_flores` role" debt noted in `architecture.md` §3.
4. **Pool and transaction primitives** (`oltpPool`, `withOLTPTransaction`, `queryOLAP`) exported
   from `@las-flores/db`.
5. **The Postgres adapters** (ten files today under `server/src/planning` and `server/src/runtime`)
   move into `db`, so the `api/planning` DB-free boundary holds and nothing new lands in `server/`.
6. **Content comes in through the importer (SC-315)**: compile stops reading the legacy `scenes`,
   `districts` and `characters` tables and reads `planning.*` instead. From-zero makes SC-315 a
   prerequisite, and SC-315 is built in `db`.
7. **Dependency direction**: `db` imports `api/*` (infrastructure depends on domain ports);
   `api/*` imports neither `db` nor `server/` (already lint-enforced).

## Identity and privacy constraints

- **The server stores:** player name, internal id, and decisions made on the platform (flags,
  current resolution, and the like). `runtime.games` is already keyed by player id with no foreign
  key to a legacy table.
- **The server never stores:** PII, the player's AI prompts, AI keys, or AI modifications. They live
  in the browser (IndexedDB). This matches the client-owned revision pin (`architecture.md` §4).
- **Guard it:** consider a schema test that fails when an identity table gains a PII-looking column
  (`email`, `phone`, `address`, `real_name` and the like), so the rule is enforced and not just stated.
- **Operator-side AI** (the authoring and intake pipeline, LiteLLM) is not player data and is
  unaffected.

## Work items

### A. Narrowed audit (do first, small)
The big questions are answered above. Remaining:
- Role model details: which roles own what, and what each is granted.
- OLAP: which events the new runtime emits (SC-509 targets the existing `AdminEventEmitter`
  contract), and what lives in `db` versus the consumer.
- Content tables and the M32 CDN `content_url` model: what moves into `planning.*`.

### B. Create `db/`, the baseline, and provisioning
- New workspace with its own tsconfig project; a runner that applies the baseline to the fresh
  OLTP and OLAP databases and keeps the idempotency guarantees (`schema_migrations` keyed on
  `(version, database_name)`, advisory lock, test `withSchemaLock`).
- Decide who runs migrations: the intake-worker today, or `db` directly.

### C. Amend the `AGENTS.md` "no new pools" rule
A second database is a second pool. The sanctioned pools are defined in `@las-flores/db` instead of
`@las-flores/infra`. This must be a deliberate edit, not drift.

### D. Move the adapters and repoint compile
Move the ten adapters. Land SC-315 in `db`. Then point `PgContentLookup` at `planning.*`.

### E. Decommission plan
Inventory every `server/` route and service as **migrate to `api/*`**, **keep until removal**, or
**drop**. For each "migrate", name the target (`planning`, `runtime`, `contracts`). Output: an ordered
migration plan and the deletion criteria for `server/` and the legacy databases.

## During the overlap (assumption, confirm before building)

The legacy `server/` keeps the legacy databases. The new backend writes the new ones. Admin
dashboards and leaderboards keep reading the legacy OLAP until cutover. New runtime events go to the
new OLAP only. This means no dashboard shows both until cutover.

## Open questions

- **Authentication without PII.** An internal id plus a player name still needs a way to log in and
  recover. Options: a device-bound id (simple, lost with the device), passkeys / WebAuthn (no PII),
  or OAuth storing only the subject id. This decides the identity table and is the next thing to settle.
- **Package location:** root `db/` (recommended: `api/` must not own infrastructure) or `api/db`?
- **Does `infra` get absorbed?** The database parts move to `db`; Redis and MinIO may stay in `infra`.
- **Cutover trigger:** what exactly marks "`api/` and the scene-centric backend are finished"?

## Done when

- [ ] Narrowed audit written up (A).
- [ ] `db/` provisions fresh OLTP and OLAP databases and owns the baseline (B).
- [ ] `AGENTS.md` pool rule updated (C).
- [ ] The ten adapters live in `db`; SC-315 is in `db`; compile reads `planning.*` (D).
- [ ] `server/` inventory with the migrate / keep / drop classification (E).
