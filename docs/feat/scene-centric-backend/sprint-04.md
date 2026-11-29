# Sprint 04 (draft)

**Status:** Draft. Per the roadmap's retro contract, Sprint 4 is chosen at the sprint-03 retro.
Only the items below are committed so far; everything else stays on the holding list in
[sprint-03/retro-notes.md](sprint-03/retro-notes.md) §5.

Work already delivered under the "S4" label before sprint 3 closed (compile, revision pointer,
pools, and the first SC-M3 runtime slice) is recorded in [backlog.md](backlog.md) and
[roadmap.md](roadmap.md), not repeated here.

## Committed so far

### Opening spike: review the merged SC-M3 runtime slice (#150)

**Question (confirmed 2026-11-03): SC-S14.** What is the smallest runtime HTTP surface that lets
the existing client start a session, keep the pin, and play one hand-authored scene, and which
process hosts it while `server/` is being retired? Write-up:
[spikes/SC-S14-runtime-http-surface.md](spikes/SC-S14-runtime-http-surface.md) (approved
2026-11-03; SC-510 and SC-407 added to the backlog). The four
candidates below were checked against the code and are answered inside SC-S14:

- The session pin is **client-owned** (`architecture.md` §4), so the server can never garbage-collect
  an old revision while a client may hold its id, and a rolled-back publish keeps serving to
  clients that pinned it. Is that acceptable, and what is the retention rule?
- The SC-M3 exit criterion "a session pins to a revision and is unaffected by a later flip" is
  proven at the server-contract level only; the client that stores the pin is not built.
- SC-501 is partly done: pinned cast and a progress table wait on A2 (scene pinning), still open.
- Pool artifacts are published and runtime-readable; nothing serves them to a client over HTTP.

Output: a short write-up in `spikes/` that answers the confirmed question and names the stories it
changes, like the earlier spike answers.

### SC-315: one-way importer `content/` → `planning.*` (M)

Moved from sprint 3. Input contract: SC-S12 (locations → `planning.locations`,
`<folder>__ambient` seed scene defs; 95 locations + 7 seed scene defs at the time; the design
below re-measures and amends it). Hand-authored fixtures already feed `composeScene`, so nothing
else is blocked on it.

**Where it lives (decided 2026-10-12):** in the new `db` package, not `server/`
([DB-PACKAGE-and-api-migration](../../issues/DB-PACKAGE-and-api-migration.md)). The new backend
moves to fresh databases, so the importer is the bridge: compile stops reading the legacy
`scenes`, `districts` and `characters` tables and reads `planning.*` instead. That makes SC-315 a
prerequisite of the `db` work, not an add-on.

#### Design (approved 2026-11-03 with every recommended answer below; not built yet)

```mermaid
flowchart LR
  L0["Acquire advisory lock<br/>pg_advisory_xact_lock"] --> C["content/<br/>districts, scenes, characters, dialogues"]
  C --> R["readContent<br/>(pure, file-only)"]
  R --> S["ImportSet<br/>rows + content hashes + issues"]
  S --> A["applyImport<br/>(same locked transaction)"]
  A --> P[("new DB: planning.districts / locations /<br/>characters / dialogues + scene_defs __ambient")]
  P --> L["PgContentLookup over planning.*<br/>(item D)"] --> K[compile]
```

**What compile reads today, and what replaces it.** `PgContentLookup` is the only legacy reader
in the new backend (`grep` of every `FROM`/`JOIN` in `server/src/planning` and
`server/src/runtime`). It answers two questions, plus a third it cannot answer yet:

| `ContentLookup` method | Legacy source today | Replacement in the new DB |
|---|---|---|
| `locations(ids)`: does the location exist, and what is its district's weather (A6 snapshot)? | `scenes s JOIN districts d ON d.id = s.district_id` | `planning.locations JOIN planning.districts` |
| `characters(slugs)`: which cast slugs exist? | `characters.slug` (backfilled from the folder name, migration 102) | `planning.characters` |
| `dialogues(slugs)` (optional; today unimplemented, so compile emits `COMPILE_DIALOGUE_REFS_UNVERIFIED`) | none: legacy `dialogue_trees` has no slug | `planning.dialogues` (thin index, see conflict 3) |

**What the importer produces** (measured against `content/` on 2026-11-03):

| Table | Key | Columns besides `content_hash`, `created_at`, `updated_at`, `retired_at` | Source rule | Rows today |
|---|---|---|---|---|
| `planning.districts` | `slug` = folder name | `name`, `weather` | each `content/districts/<folder>/`; `weather` from `district_<folder>.yaml` when present, else `clear` (098's default) | 13 (2 have a YAML: `city` overcast, `industrial` smog) |
| `planning.locations` | `id` = YAML `id` (UUID, so `SceneDef.location` stays valid) | `slug` (folder), `name`, `kind` (`scene`/`location`), `district_slug` → `planning.districts` | 75 `content/districts/*/locations/*/*.yaml` take their **folder's** district. 22 `content/scenes/*/*.yaml` take their `district` text, normalised, which must equal a district folder | 97 (no duplicate ids) |
| `planning.characters` | `slug` = folder name (same rule as `upsert.ts:24-26`) | `id` (YAML), `name` | every `content/characters/<folder>/*.yaml` | 199 |
| `planning.dialogues` | `slug` = file basename without `.yaml` | `id` (YAML), `path` | every `content/dialogues/**/*.yaml` outside `assets/` | 73 (basenames unique and identifier-valid) |
| `planning.scene_defs` (existing) | `<folder>__ambient` | per SC-S12, with the changes below | scene YAMLs with situational data (dialogue refs, npcs or a story-beat gate) | 9 |

Seed scene def fields: `title` = the scene YAML's `name`. `description` = the scene YAML's
`description` (trimmed, falling back to `name` if empty). `location` = the scene YAML's `id`.
`dialogue_refs` = `available_dialogues`
mapped UUID → dialogue slug, **in order** (26 of 26 resolve today). `availability` =
`flag('<required_story_beat>')` (`cafe` only), else `TRUE`. `time = weather = null`,
`role_slots = items = slot_lines = []`, `priority = 0`. `id` is a deterministic UUID derived from
the slug, so a re-import never mints a new one. Not imported, and listed in the run report:
backdrops and asset URLs, `idle_thoughts`, `features`, `ambiance`, and the other location fields
compile does not read.

**Idempotency (the SC-403 pattern, already in `PgSceneDefRepository.upsertIfChanged`).**
- `content_hash` = sha256 of the canonical JSON of the **normalised row**, not of the YAML bytes.
  A comment, a whitespace change or a change to a field the importer drops does not touch the row.
- Write: `INSERT … ON CONFLICT (key) DO UPDATE … WHERE content_hash IS DISTINCT FROM EXCLUDED.content_hash AND retired_at IS NULL`.
  An unchanged row is a skip with no `updated_at` change. Seed scene defs go through
  `upsertIfChanged` itself.
- An importer-owned key that is in the database but no longer in `content/` is **retired** (`retired_at`), never
  deleted. A retired key that reappears is an error (the existing `SceneDefRetiredError` rule), and
  the run aborts.
- One transaction for the whole run, acquiring `pg_advisory_xact_lock(hashtext('planning_import'))`
  **before** `readContent` reads `content/` (so two runs serialise across both the filesystem read
  and the DB write, preventing a stale snapshot from retiring files added by a newer run), and a
  failed run writes nothing.
- Report: `created / updated / unchanged / retired` per table, plus issues. **Acceptance: a
  second run over the same tree reports everything `unchanged`.**

**Ownership (proposal §7.2: one owner of canon, one-way import, no write-back).** YAML stays
canonical for existing content, so the importer is the only writer of `planning.districts`,
`locations`, `characters` and `dialogues`. The planning role gets SELECT only, settled in the role
model (issue item A). In the shared `planning.scene_defs` table the importer owns exactly the
`__ambient` slugs. SC-601 intake must reject authoring one; overlays on them are allowed.

**Where it lives and what it waits on.** `db/src/import/`: `read-content.ts` (pure:
`content/` → `ImportSet`, no DB), `apply-import.ts` (writes, takes an injected query function like
the existing `Pg*` adapters), and a CLI (`npm run import:content --workspace=db`). It is run
explicitly and **never at boot** (AGENTS "boot-aborting seed calls"). It imports `shared` (the
existing YAML schemas) and `api/*` (`SceneDef`, `validateWeatherTag`, `upsertIfChanged`'s hash),
which matches the decided dependency direction.
- The pure half can be built and fully unit-tested now.
- The write half needs **a minimal issue item B** (the `db/` workspace, its runner, and a baseline
  that holds the four new tables) and **item C** (the `AGENTS.md` pool rule, plus the content
  layering line "`server/` = sole mediator", which `db/` now shares). Neither is scheduled.
  Without them SC-315 can only land as a legacy migration 109 in `server/`, which the db
  decision rules out.
- Item D (repoint `PgContentLookup`) follows SC-315.

**Conflicts with the SC-S12 contract (decided 2026-11-03: each as recommended after the →; this
amends SC-S12's importer contract):**
1. **Location store.** SC-S12 kept legacy `public.scenes` as the location store and
   `planning.locations` as a thin mirror, with compile reading backdrops through it. A fresh
   database has no legacy row. → `planning.locations` carries `district_slug` itself. Compile
   reads no backdrop today, so nothing is lost for compile. Serving a scene (SC-S14's SC-510)
   will need a backdrop, which belongs to the look and asset model (SC-8xx), not here.
2. **District source.** The YAML `district` text is unreliable: 71 of the 75 location YAMLs have
   none or name another district than their folder (for example `north/electric_vehicle_zone`
   says "City District"), and 3 scene YAMLs name a district with no folder
   (`school_classroom` "Universidad del Valle", `rainy_street_motorcycle` and
   `secondary_city_sunset` "South Las Flores"). → Use the folder rule for locations. For the 3
   scenes, fix the YAML to an existing district name (`Northeast`, `South`), not an alias map.
   The importer reports a disagreement as a warning and an unknown district as an error.
3. **Dialogue refs.** SC-S12 copies `available_dialogues` (UUIDs), but `SceneDef.dialogue_refs`
   is defined as slugs "so scenes survive re-imports". → Map each UUID to its dialogue file's
   basename through a thin `planning.dialogues` index (no nodes: compiling those is SC-407's
   job). Compile can then implement `dialogues()` and stop emitting the unverified hint.
4. **Dangling refs.** SC-S12 says to report them; R10 says to fail at compile. → Fail the run.
   There are 0 today.
5. **NPCs.** SC-S12 seeds `participants` from `metadata.npcs`, but SC-301 deferred
   `participants`, and role slots need an authored `position` (`left`/`center`/`right`). → Do not
   import npcs (8 character ids, all resolvable), and list them in the report. The alternative,
   role slots with invented positions, would be the importer authoring content.
6. **Story-beat gate.** `cafe`'s `required_story_beat: act1_awakening` becomes
   `flag('act1_awakening')` per SC-S12. Nothing in the new runtime sets that flag, so
   `cafe__ambient` stays unavailable until a beat-to-flag bridge exists. → Keep the gate (showing
   the scene too early is worse) and list the bridge as a follow-up.
7. **Counts moved since SC-S12.** 97 locations (not 95), 9 seed defs (not 7: `van_der_meer_atrium`
   and `van_der_meer_yacht` were added), 26 dialogue refs (not 21). `rooftop_vigil` still has no
   YAML (a warning).

**Behaviour that changes against the legacy DB, deliberately.** YAML is canonical and the legacy
rows have drifted, so compile parity is checked against the YAML, not the legacy tables:
- 23 locations get real district weather (18 in `city` → overcast, 5 in `industrial` → smog).
  Legacy files them under `unknown`, `city-district` or `industrial-zone`, all clear.
- `cafe`'s legacy row points at `old-town` (fog), but its YAML says South (clear).
  `apartment`'s legacy row points at `downtown`.
- The legacy `old-town` fog default has no content source and does not come across.

**Acceptance tests (written first when building).**
- Unit, pure: the district rule and its three error cases, the UUID → slug mapping with order
  kept, seed-def derivation, and hash stability (a comment or dropped-field edit keeps the hash;
  a `name` edit changes it).
- Postgres: a second run is all `unchanged` with `updated_at` untouched; a removed file retires
  the row; a retired key that reappears aborts with nothing written; two concurrent runs
  serialise.
- Real tree: importing `content/` has no errors and the expected warnings, and the 9 seed defs
  compile through the `planning.*` lookup with no R10 errors.

**Size:** M becomes **M-L** (four tables instead of one, plus the dialogue index). This excludes
item B.

## Direction decided, scheduling open

The `db` package (fresh databases, role model, adapters out of `server/`) is decided but not yet
scheduled; Sprint 4's contents are chosen at the retro. The next question to settle first is
authentication without PII: decided 2026-11-03, passkeys at first run (issue doc, decision 5).
Recovery codes are still open.
