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

### PR #258 rebase and analyzer follow-up — 2026-12-09

The PR branch was rebased from `257d5e6` onto `main` at `cf26b8a`. The
`package.json` conflict was additive; the resolution retains `tenant-scope`,
`plan:status`, and `skills:check`.

Files: `eslint.config.mjs`, `scripts/plan-status.ts`,
`scripts/test/plan-status.test.ts`, `docs/plan-status.md`, and this plan.

The follow-up fixes the CodeQL backslash-escaping alert, removes the unsafe
heading regex and computed table-cell indexing, skips symlinked plan entries,
and scopes the filesystem-path lint rule to the generator with a narrow
justification. Regression coverage checks decided-status preservation,
backslash-plus-pipe escaping, and symlink exclusion.

Commands on Node 24.22.3:

- `node node_modules/vitest/vitest.mjs run scripts/test/plan-status.test.ts`
  -> PASS (10 tests).
- `npm run plan:status -- --check` -> PASS.
- `npm run check:fast` -> PASS (11/11).
- `npm run verify` -> PASS (`check` all 14 steps; coverage 16 files / 124
  tests, 86.44% statements, 80.14% branches, 86.87% functions, 88.37% lines).
- `npm run signals -- verify --set feedback` -> green (11/11).
- `npm run signals -- verify --set verification` -> green (14/14).

GitHub checks on the rebased head are pending push; the existing PR head
remains conflicting until the update is pushed.

## Risks / open questions

- The freshness test runs in the `tests` sensor (verification/release sets),
  not in `check:fast`; a plan edit therefore fails `verify`/CI rather than the
  fast loop. Adding it to `check:fast` would mean a new sensor registration in
  `scripts/check.ts`, `scripts/dev-harness/sensors.ts`, and `do-harness.toml`
  plus the parity test — deferred as a separate slice.
- Older plans without a recognizable status line render as `—`; that is
  deliberate, not a parse failure to fix by guessing.
