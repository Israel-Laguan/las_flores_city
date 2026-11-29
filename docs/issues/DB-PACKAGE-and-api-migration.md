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
| 2 | Player identity | A **thin identity layer on the server**: a constrained pseudonymous handle (or client-only name), an internal id, and the decisions the player made on the platform. **Never PII**, and never the player's AI prompts, AI keys or AI modifications; those stay in the player's browser (IndexedDB). |
| 3 | OLAP | **In scope.** Event analysis needs it. |
| 4 | The legacy databases and `server/` | **Decommissioned** when `api/` and the scene-centric backend are finished. |
| 5 | Authentication (decided 2026-11-03) | **Passkeys (WebAuthn)**, registered at first run with no anonymous phase. The existing JWT cookie session is reused after login. Patreon stays a linked entitlement, not a login. The device-bound id is the dev path only. Operator login is out of scope. Recovery codes are still open. See "Authentication without PII". |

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
2. **Baseline migrations**: a clean baseline derived from the new-backend migrations (095–108),
   not a verbatim replay of those 14 files. Migrations 098 (`districts.weather`), 099–100
   (`migration_log`), and 102–103 (`characters.slug` and rich fields) `ALTER` legacy tables created in
   001–094 and therefore cannot run standalone on an empty database. The baseline drops 099–100 and
   replaces the legacy `ALTER`s in 098/102/103 with fresh `CREATE TABLE` definitions for
   `planning.districts`, `planning.locations`, `planning.characters`, and `planning.dialogues`
   (populated by SC-315), alongside the pure `planning.*`, `publish.*`, and `runtime.*` DDL from
   096–097, 101, and 104–108. Migration 095 (`095_planning_runtime_schemas.sql`) also cannot be
   replayed verbatim because it hard-codes `GRANT CONNECT ON DATABASE las_flores`; the fresh-DB
   provisioning/baseline step must adapt database-level `CONNECT` grants to each newly named
   OLTP/OLAP database (e.g. via `current_database()` or parameterized provisioning) rather than
   granting connectivity on the legacy `las_flores` database. The 94 legacy migrations do not come along.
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

- **The server stores:** a constrained pseudonymous handle, internal id, and decisions made on the platform (flags,
  current resolution, and the like). `runtime.games` is already keyed by player id with no foreign
  key to a legacy table. Free-form player display names are either kept client-side in IndexedDB or
  restricted by a strict pseudonymous handle policy (generated callsign or `[a-z0-9_-]{3,24}`, no
  spaces, `@`, or email/real-name patterns, with UI copy forbidding real names).
- **The server never stores:** PII, the player's AI prompts, AI keys, or AI modifications. They live
  in the browser (IndexedDB). This matches the client-owned revision pin (`architecture.md` §4).
- **Guard it:** consider a schema test that fails when an identity table gains a PII-looking column
  (`email`, `phone`, `address`, `real_name` and the like), so the rule is enforced and not just stated.
- **Operator-side AI** (the authoring and intake pipeline, LiteLLM) is not player data and is
  unaffected.

## Authentication without PII (decided 2026-11-03: passkeys)

> **Status:** decided 2026-11-03 (decision 5): passkeys at first run (see Decisions 1, 2, and 4 in
> §Decisions below). Recovery codes (Decision 3) remain open. This decides the identity table in `db/`.

### What the code does today

| Fact | Where | What it means here |
|---|---|---|
| `runtime.games.player_id` is `UUID NOT NULL` with no foreign key and no other identity column | migration 108 | Any scheme that yields a UUID plugs in. Nothing in `runtime.*` changes |
| Player login is email + bcrypt password. `users.email` is `NOT NULL UNIQUE` | `server/src/routes/auth.ts`, `\d users` | The legacy identity is PII by design. Nothing in it carries over |
| After login, a 24 h JWT `{ userId }` goes in the `jwt_session` HttpOnly cookie. `authMiddleware` sets `req.userId` | `server/src/middleware/auth.ts`, `server/src/utils/cookies.ts` | The session layer holds no PII and can be reused as is. Only the "prove who you are" step changes |
| `dev-login` takes a client-supplied `userId` and has to invent `dev-player-<id>@example.com` to satisfy `email NOT NULL` | `server/src/routes/auth.dev-handlers.ts` | Dev already works like a device-bound id, with no proof of possession |
| The server stores the player's AI key encrypted (`users.ai_key_ciphertext`, `ai_key_iv`). The client keeps the AES key in **localStorage** (`ai_local_key`) | `server/src/routes/settings.ts`, `client/src/utils/crypto.ts` | **Conflicts with decision 2** (never AI keys on the server). The client uses no IndexedDB anywhere today. The new backend must not port `/settings/ai-key`; the key moves wholly to the browser |
| Patreon OAuth is hand-rolled with `fetch` and asks for `email,full_name`, but persists only `patreon_id` and the access/refresh tokens | `server/src/routes/patreon.ts`, `user_entitlements` | Precedent for "keep only the subject id". It also shows the risk: the provider sends PII on every login, and keeping it out relies on code review |
| The Patreon `/callback` has no auth check and takes `state` as the user id | `patreon.ts:62-67` | Anyone can bind their Patreon to another user's id. Legacy and never deployed, but an OAuth option in `db/` must use an unguessable `state` bound to the session |
| No WebAuthn or OAuth library is installed | `node_modules` | Every option except device-bound adds dependencies |

### The three options

| | Device-bound id | Passkeys (WebAuthn) | OAuth, subject id only |
|---|---|---|---|
| What the server stores | a random player id | player id, credential id, public key, sign counter | player id, provider, provider `sub` (plus tokens only if an API is called later) |
| PII stored | none | none (the WebAuthn user handle is our random id) | none, **if** the code drops what the provider sends. A discipline, not a structure |
| Survives a lost device or cleared site data | **no** | yes for synced passkeys (platform keychains, password managers) or a second registered passkey; no for a single unsynced hardware key | yes, while the provider account exists |
| Cross-device | no (an export code would be a password by another name) | yes (sync, or cross-device QR sign-in) | yes |
| Third party in the login path | none | none (the browser and OS only) | yes: one app registration, secret and redirect URI per provider |
| New dependencies | none | WebAuthn verification (for example `@simplewebauthn/server` + `/browser`) | none if hand-rolled like Patreon, or an OIDC client |
| Constraints | none | secure context (HTTPS, or `localhost` in dev); relying-party id bound to the domain | provider availability; players need an account there |
| Recovery | none | a second passkey; optionally one-time recovery codes stored hashed | the provider's |
| Testing | trivial | Chromium virtual authenticator in Playwright; library-level unit tests | provider mocks |

### Recommendation: passkeys

- It is the only option where "no PII" holds **structurally and across devices**. Device-bound
  ids hold no PII but lose the account with the device. OAuth is recoverable, but the provider
  hands us email and name at every login, so "no PII" becomes a code-review rule. The Patreon
  code already asks for both.
- Losing an account is costly here. Flags are permanent and old games are kept as history
  (migration 108), so a scheme that loses the account when site data is cleared throws away
  exactly what the platform promises to keep.
- It changes the least code. Login becomes WebAuthn registration and assertion. After that,
  the existing JWT cookie and `authMiddleware` issue and check the session unchanged, so
  SC-S14's `/runtime` handlers do not change.
- Patreon stays what it is today: a **linked entitlement**, not a login method.
- The device-bound id stays only as the dev path (`dev-login`), so tests and local play need no
  authenticator.

Sketch for the `db/` baseline (shape only, settled when B is built):

```sql
identity.players  (player_id UUID PK DEFAULT gen_random_uuid(),
                   handle TEXT NOT NULL CHECK (handle ~ '^[a-z0-9_-]{3,24}$'),
                   created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())
identity.passkeys (credential_id BYTEA PK, player_id UUID NOT NULL REFERENCES identity.players,
                   public_key BYTEA NOT NULL, sign_count BIGINT NOT NULL, transports TEXT[],
                   created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_used_at TIMESTAMPTZ)
```

`identity.players.handle` enforces a pseudonymous handle policy (auto-generated callsign by default or
lowercase slug `[a-z0-9_-]{3,24}` — no spaces, `@`, or free-text real names; any richer display name
lives only in the player's browser IndexedDB). Platform decisions (entitlements, the Patreon link, purchases) go in separate tables keyed by
`player_id`, never as columns on `identity.players`. The guard test from "Identity and privacy
constraints" covers `identity.*` (no `email`, `phone`, `address`, `real_name`, `full_name`,
`birth*` and the like) and the whole new database (no `ai_key*` or `*prompt*` column).

### Decisions

1. **Decided:** passkeys.
2. **Decided:** a passkey at first run (one prompt, no anonymous phase), not guest-first.
3. **Open:** recovery codes, yes or no. Without them, a player who loses every passkey loses the
   account.
4. **Decided:** operator login (admin, intake) is out of scope: operators are not players and keep the
   legacy admin login until item E decides otherwise.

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
**drop**. It must also name the process that takes over the `/runtime` HTTP mount (SC-510) from `server/`
(SC-S14: the handlers live in `api/runtime/src/serve/`, only the mount moves). For each "migrate", name the target (`planning`, `runtime`, `contracts`). Output: an ordered
migration plan and the deletion criteria for `server/` and the legacy databases.

## During the overlap (assumption, confirm before building)

The legacy `server/` keeps the legacy databases. The new backend writes the new ones. Admin
dashboards and leaderboards keep reading the legacy OLAP until cutover. New runtime events go to the
new OLAP only. This means no dashboard shows both until cutover.

## Open questions

- **Passkey recovery codes.** Passkeys at first run are decided (2026-11-03, decision 5); whether to
  issue and store hashed one-time recovery codes for players who lose every passkey remains open.
- **Package location:** root `db/` (recommended: `api/` must not own infrastructure) or `api/db`?
- **Does `infra` get absorbed?** The database parts move to `db`; Redis and MinIO may stay in `infra`.
- **Cutover trigger:** what exactly marks "`api/` and the scene-centric backend are finished"?

## Done when

- [ ] Narrowed audit written up (A).
- [ ] `db/` provisions fresh OLTP and OLAP databases and owns the baseline (B).
- [ ] `AGENTS.md` pool rule updated (C).
- [ ] The ten adapters live in `db`; SC-315 is in `db`; compile reads `planning.*` (D).
- [ ] `server/` inventory with the migrate / keep / drop classification, ordered migration plan (including the `/runtime` HTTP mount handoff), and deletion criteria for `server/` and the legacy databases (E).
