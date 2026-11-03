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
[spikes/SC-S14-runtime-http-surface.md](spikes/SC-S14-runtime-http-surface.md) (awaiting
approval; its proposed backlog changes, new SC-510 and SC-407, are not applied yet). The four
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
`<folder>__ambient` seed scene defs; 95 locations + 7 seed scene defs). Hand-authored fixtures
already feed `composeScene`, so nothing else is blocked on it.

**Where it lives (decided 2026-10-12):** in the new `db` package, not `server/`
([DB-PACKAGE-and-api-migration](../../issues/DB-PACKAGE-and-api-migration.md)). The new backend
moves to fresh databases, so the importer is the bridge: compile stops reading the legacy
`scenes`, `districts` and `characters` tables and reads `planning.*` instead. That makes SC-315 a
prerequisite of the `db` work, not an add-on.

## Direction decided, scheduling open

The `db` package (fresh databases, role model, adapters out of `server/`) is decided but not yet
scheduled; Sprint 4's contents are chosen at the retro. The next question to settle first is
authentication without PII: decided 2026-11-03, passkeys at first run (issue doc, decision 5).
Recovery codes are still open.
