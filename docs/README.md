# Las Flores 2077 Documentation

Central index for project architecture, content authoring, game design, and operations.

> **Backlog & Roadmap:** Active feature specs and tasks live in **GitHub Issues** (`gh issue list`), not in markdown backlogs.

---

## Architecture (`docs/architecture/`)

- [SCENE_CENTRIC_BACKEND.md](architecture/SCENE_CENTRIC_BACKEND.md) — `api/{contracts,planning,runtime}` module boundaries, R1–R14 invariants, spike verdicts, and `@las-flores/db` direction.
- [RUNTIME_AND_INTAKE.md](architecture/RUNTIME_AND_INTAKE.md) — Dual-process `server/` runtime (`index.ts` + `intake.ts`), M32 CDN content delivery, durable jobs, and retirement gates.
- [ADMIN_ARCHITECTURE.md](architecture/ADMIN_ARCHITECTURE.md) — `admin/` Next.js 16 App Router architecture, `adminFetch` patterns, and page conventions.
- [DATA_INTAKE.md](architecture/DATA_INTAKE.md) — Content intake paths (YAML authoring, Story Builder, lore/asset generation).
- [GRAPH_AUTHORING_ARCHITECTURE.md](architecture/GRAPH_AUTHORING_ARCHITECTURE.md) — Neo4j authoring IR, critique annotations, and delta review (legacy `server/`).
- [TIME_TRAVEL_ARCHITECTURE.md](architecture/TIME_TRAVEL_ARCHITECTURE.md) — Mystery lifecycle, atomic breakthrough lock, OLAP telemetry, and leaderboard worker.
- [UI_STYLE_SYSTEM.md](architecture/UI_STYLE_SYSTEM.md) — `@las-flores/ui` design tokens, theme namespaces, and CSS contract.

## Content Authoring (`docs/authoring/`)

- [ASSET_EXPRESSION_VOCABULARY.md](authoring/ASSET_EXPRESSION_VOCABULARY.md) — Canonical character portrait expressions and scene background environment variants.
- [PROMPT_AUTHORING_GUIDE.md](authoring/PROMPT_AUTHORING_GUIDE.md) — `.prompt.md` file layout, v2 frontmatter spec, art-style lock, and gotchas.
- [VARIANT_GENERATION_RUNBOOK.md](authoring/VARIANT_GENERATION_RUNBOOK.md) — Scene background variant authoring and publish runbook.
- [SCENE_OVERLAY_AUTHORING.md](authoring/SCENE_OVERLAY_AUTHORING.md) — Authoring base scenes and flag-gated overlays.
- [PERSONALITY_POOL_AUTHORING.md](authoring/PERSONALITY_POOL_AUTHORING.md) — Shared personality pools, slot lines, and specificity ladder.
- [RELATIONSHIP_AUTHORING.md](authoring/RELATIONSHIP_AUTHORING.md) — Canonical 6-axis / 5-act relationship contract and template.
- [AKOOL_IMAGE_CLI.md](authoring/AKOOL_IMAGE_CLI.md) — AKOOL CLI, direct API, and MCP image/video generation tutorial.

## Game Design (`docs/design/`)

- [GAME_DESIGN.md](design/GAME_DESIGN.md) — Core concept, mechanics, tone, and content pipeline.
- [UX_DECISIONS.md](design/UX_DECISIONS.md) — Player-facing UX principles (single Start Game button, TB commitment).
- [TILE_MAP_DESIGN.md](design/TILE_MAP_DESIGN.md) — Tile-based city map design decisions.

## Operations (`docs/operations/`)

- [DEVELOPMENT_SETUP.md](operations/DEVELOPMENT_SETUP.md) — Podman-first (and Docker) local stack setup, ports, and container workflows.
- [MINIO_AND_ASSET_IMPORT.md](operations/MINIO_AND_ASSET_IMPORT.md) — Object storage (PGSTY Silo / MinIO) persistence, backups, and draft asset import.
- [TESTING_AND_STRESS_GUIDE.md](operations/TESTING_AND_STRESS_GUIDE.md) — Unit, integration, Podman, `api/` workspace, and k6 stress testing.
- [LITELLM.md](operations/LITELLM.md) — Host-side LiteLLM proxy setup for Podman containers.
- [STORY_BUILDER_OPERATIONS.md](operations/STORY_BUILDER_OPERATIONS.md) — `plan:intake` CLI and Story Builder operational runbook.
- [DEPENDENCIES.md](operations/DEPENDENCIES.md) — Dependency pinning (`~`) policy and Dependabot cadence.

## Dev Authoring References (`docs/lore/`)

- [lore/README.md](lore/README.md) — Prompt-writing guidelines (`PROMPT_GUIDELINES.md`), prompt library, and art/extraction guides.

---

## Active GitHub Issues

| Issue | Topic |
|---|---|
| [#164](https://github.com/Israel-Laguan/las_flores_city/issues/164) | `@las-flores/db` baseline + `runtime.*` schema + `SC-315` importer (retire `server/`) |
| [#165](https://github.com/Israel-Laguan/las_flores_city/issues/165) | `api/runtime`: Deterministic World Tick, active story clocks & proactive phone inbox |
| [#166](https://github.com/Israel-Laguan/las_flores_city/issues/166) | `api`: Posture-driven Event Cards & Season Ending Codex |
| [#167](https://github.com/Israel-Laguan/las_flores_city/issues/167) | `client` + `api/runtime`: Optional AI Hangout Mode |
| [#169](https://github.com/Israel-Laguan/las_flores_city/issues/169) | `SC-M3`: Runtime HTTP surface & dialogue artifacts (`SC-510`, `SC-407`) |
| [#170](https://github.com/Israel-Laguan/las_flores_city/issues/170) | `SC-M4/M5`: Scene-shaped intake, `entity_edges` & narrative consistency checkers |
| [#171](https://github.com/Israel-Laguan/las_flores_city/issues/171) | `SC-M6`: Activity, Look/Asset model & legacy DB retirement |
| [#172](https://github.com/Israel-Laguan/las_flores_city/issues/172) | RFC: Dialogue caching & character casting |

> **Temporarily Deferred (in place):** `docs/CHARACTER_REGEN_QUEUE.md` (active asset generation) and `docs/milestones/` (proposed M52–M54 milestones).
