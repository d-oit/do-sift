# Plan 091 — generated plan status index (issue #255)

Status: in progress (2026-12-05). Owner: agent.

## Context

Issue #255 proposed a development guide, plan/ADR indexes, and plugin/MCP docs.
Re-reading the tree first showed most of it already exists from plan 036:
`docs/README.md` (hub), `docs/contributing-guide.md` (setup + plugin
walkthrough), `docs/architecture/README.md` (system overview incl. the plugin
kernel), `docs/decisions/README.md` (ADR index), `docs/plugin-isolation.md`,
and `docs/mcp-protocol-audit.md`.

The real gap is the **plan status index**: `plans/README.md`'s "Current queue"
is hand-maintained and lists a subset of the 87 plan files (089/090 are not
there). A generated table removes the drift.

## Tasks

| ID     | Task                                                                                           | Status |
| ------ | ---------------------------------------------------------------------------------------------- | ------ |
| DOC-01 | `scripts/plan-status.ts`: parse `plans/0NN-*.md` title + status, render a Markdown index       | done   |
| DOC-02 | Generate `docs/plan-status.md` and link it from `docs/README.md` and `plans/README.md`         | done   |
| DOC-03 | `npm run plan:status` (+ `--check`) to regenerate / verify the index                           | done   |
| DOC-04 | Freshness test: CI fails when the generated file is stale (`scripts/test/plan-status.test.ts`) | done   |
| DOC-05 | Verification: `npm run check:fast`, focused vitest, `npm run verify`                           | done   |

## Implementation notes

- Status parsing accepts the shapes actually present: a leading `Status:` line,
  a `- Status: ...` bullet, or a status in the first heading's parentheses.
  Plans without a recognizable status render as `—` rather than guessing.
- The index is sorted newest-first by plan number.
- `--check` compares the generated text with the committed file and exits 1 on
  drift; the test suite runs the same comparison, so the verification set fails
  when a plan row changes without regeneration.
- Reading lives behind a small `listPlanFiles` helper with a literal `plans`
  directory argument, keeping the script's filesystem use simple.

## Evidence

- `npm run plan:status` — wrote `docs/plan-status.md` (88 plans).
- `npm run plan:status -- --check` — PASS (index current).
- `npx vitest run scripts/test/plan-status.test.ts` — 7/7 pass.
- `npm run check:fast` — PASS 9/9.
- `npm run verify` — PASS (check + test:coverage).
- No approval-boundary files touched (no workflow, policy, invariants).

## Risks / open questions

- The freshness test runs in the `tests` sensor (verification/release sets),
  not in `check:fast`; a plan edit therefore fails `verify`/CI rather than the
  fast loop. Adding it to `check:fast` would mean a new sensor registration in
  `scripts/check.ts`, `scripts/dev-harness/sensors.ts`, and `do-harness.toml`
  plus the parity test — deferred as a separate slice.
- Older plans without a recognizable status line render as `—`; that is
  deliberate, not a parse failure to fix by guessing.
