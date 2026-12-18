# Plan 103 — Docs discoverability closeout (#255)

Status: done (2026-12-15; DISC-01…DISC-05, issue #255). Owner: maintainer.

## Context

Issue #255 asked for five discoverability improvements. Plan 091 landed the
plan status index (`docs/plan-status.md`, `npm run plan:status`), and plan 036
had already produced the documentation hub (`docs/README.md`), the
contributor walkthrough (`docs/contributing-guide.md`), the architecture
index, the ADR index (`docs/decisions/README.md`), and the plugin isolation
note. Three gaps remain:

1. **No local run path.** The setup section jumps from `npm install` straight
   to writing a plugin. Running the server, hitting a route, and using the CLI
   against the same database is only documented inside `docs/deployment.md`,
   which reads as an operator document, not a first-run guide.
2. **No MCP host configuration.** `docs/api.md` documents the MCP stdio bridge,
   its env vars, and its tools, but not how a host (`mcpServers` fragment)
   launches it, so "how do I connect this to my agent" is unanswered.
3. **Stale plan status.** `plans/101-research-diff-271.md` still declares
   `RDIFF-01 in-progress` on `main` after PR #278 merged, and the generated
   index repeats it, because that flip lived in the collections slice that was
   deliberately excluded there.

The routes table in `docs/api.md` also lost its row boundaries around
`/api/evidence`, `/api/answers`, `/api/compare`, and `/workspaces` (several
rows collapsed into one line), which hides four routes from readers.

## Scope and decisions

- **Extend, do not duplicate.** The run recipe lives in the contributor guide
  as a `### Run it locally` subsection of setup, linking to `docs/api.md` for
  routes and `docs/deployment.md` for the full environment table. No new
  `DEVELOPMENT.md`, no second copy of the env matrix.
- **Document only what was executed.** Every command, output line, and anchor
  in the new prose was run on this branch: `GET /healthz` → `{"ok":true}`,
  `GET /readyz` → `{"ok":true}`, `POST /api/research` streaming
  `event: source` with the fixture provider, `research list` printing the run
  row, and the MCP bridge answering `initialize` + `tools/list` with three
  tools (`search`, `answer`, `evidence`).
- **MCP host example states the migration boundary.** The bridge applies
  `migrations/` itself (`composeMcpHost`), while the CLI does not, so the
  guide says the server must have started once before the CLI opens that file.
- **Status flip is bookkeeping, not behavior.** Plan 101's status line and the
  regenerated index change; no code changes.

## Tasks

| ID      | Task                                                                                     | Method / gate                                                                  | Status |
| ------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------ |
| DISC-01 | Local run subsection in the contributor guide (server, SSE smoke, CLI, redaction note).  | `vertical-event-slice`; `tests`, `evals`, `skills`, `feedback`, `verification` | done   |
| DISC-02 | MCP host configuration example in `docs/api.md`; hub rows updated in `docs/README.md`.   | `vertical-event-slice`; `tests`, `evals`, `skills`, `feedback`, `verification` | done   |
| DISC-03 | Repair the collapsed routes table rows in `docs/api.md`.                                 | `vertical-event-slice`; `tests`, `evals`, `skills`, `feedback`, `verification` | done   |
| DISC-04 | Flip plan 101 to done, regenerate the plan index, add the queue entry.                   | `vertical-event-slice`; `tests`, `evals`, `skills`, `feedback`, `verification` | done   |
| DISC-05 | Gates: `check:fast`, focused `links`, `verify`, `plan:status --check`, signals feedback. | `vertical-event-slice`; `tests`, `evals`, `skills`, `feedback`, `verification` | done   |

## Ordered subtasks

1. Read the hub, contributor guide, architecture index, API doc, deployment
   doc, and the link checker so the new prose links to headings that exist.
2. Execute the commands the prose will claim (server with fixture providers,
   `/healthz`, `/readyz`, SSE research, CLI `research list`, MCP
   `initialize` + `tools/list`) and record the observed output.
3. Write the run-it-locally subsection, the MCP host fragment, the table
   repair, and the status flip; regenerate `docs/plan-status.md`.
4. Run the fast gate, the link sensor, the full verification set, and the
   dev-signal feedback receipt; record evidence below.

## Acceptance

- A new contributor can go from `npm install` to a stored search run and a CLI
  listing without opening an operator document; every command in the new prose
  has been executed on this branch and its output matches.
- The MCP section shows a host fragment that starts the bridge with the
  documented env vars, and says which component applies migrations.
- `docs/README.md` reaches both the run path and the MCP section; the link
  sensor passes with no missing anchors.
- `plans/101-research-diff-271.md` and `docs/plan-status.md` both read `done`,
  and `npm run plan:status -- --check` passes.
- No behavior change: no code, migration, workflow, policy, or invariant edit.

## Evidence

### DISC-01…DISC-05 evidence (2026-12-15)

Files: `docs/contributing-guide.md` (`### Run it locally`),
`docs/api.md` (MCP host fragment, repaired routes table), `docs/README.md`,
`README.md`, `plans/101-research-diff-271.md`, `plans/README.md`,
`docs/plan-status.md` (regenerated), `plans/103-docs-discoverability-255.md`.

Commands and results — every command the new prose claims was executed on this
branch:

- Server with fixture providers on port 8098
  (`DO_SIFT_OWNERS=me DO_SIFT_SEARCH_PROVIDER=fixture
DO_SIFT_MODEL_PROVIDER=fixture DO_SIFT_DEV_BYPASS=1 DO_SIFT_DEV_OWNER=me
DO_SIFT_DB_URL=file:/tmp/qs-run2.db DO_SIFT_PORT=8098 npx tsx
apps/server/src/index.ts`) → `do-sift listening on http://127.0.0.1:8098`.
- `curl -s http://127.0.0.1:8098/healthz` → `{"ok":true}`;
  `curl -s http://127.0.0.1:8098/readyz` → `{"ok":true}`.
- `curl -sN -X POST …/api/research -d '{"question":"What is marginalia
search?"}'` → `event: source` with
  `{"url":"https://docs.test/fts5","passageCount":4,…}` followed by more events.
- `npx tsx apps/cli/src/index.ts research list --owner me --db
file:/tmp/qs-run2.db` → one `completed` row, `documents_stored 2`,
  `passages_stored 7`, question `[REDACTED]`.
- `npx tsx apps/cli/src/index.ts owners list --db file:/tmp/qs-scratch.db` on a
  never-migrated file → `error: SQLITE_ERROR: no such table: owners`, the
  caveat the guide now states.
- MCP probe: `initialize` + `notifications/initialized` + `tools/list` piped
  into `npx tsx apps/mcp/src/index.ts` → `protocolVersion` `2025-11-25`,
  `serverInfo` do-sift 0.1.0, tools `search`, `answer`, `evidence`.
- `npx tsx scripts/markdown-links.ts` → PASS (180 files, 239 links, 1184
  headings), so the new `#run-it-locally` and
  `#model-context-protocol-mcp-surface` anchors resolve.
- `npm run plan:status -- --check` → PASS (index current).
- `npm run check:fast` → 11/11 PASS.
- `npm run verify` → full check 14/14 PASS (incl. build), coverage 16 files /
  124 tests, then the unit suite 124 passed.

Risks/open questions: the MCP bridge composes a fixture-backed host, so the
fragment documents an offline protocol surface — a host that needs live search
still goes through the HTTP composition, which owns the terms gates and
safe-fetch pipeline. The `mcpServers` key is a client convention rather than
part of the MCP specification, so no test can pin it; a host that renames it
needs a doc edit. The routes-table repair is layout only — no route, handler,
or contract changed.

Status: done.
