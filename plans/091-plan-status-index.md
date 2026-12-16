# Plan 091 — generated plan status index (issue #255)

Status: done (2026-12-16; DOC-01…DOC-05 complete, issue #255 closed by plan 103). Owner: agent.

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

Files: `package.json`, `eslint.config.mjs`, `scripts/plan-status.ts`,
`scripts/test/plan-status.test.ts`, `docs/plan-status.md`, and this plan.

The follow-up fixes the CodeQL backslash-escaping alert, makes status-line
matching linear, removes computed table-cell indexing and the captured row
formatter, skips symlinked plan entries, and scopes the filesystem-path lint
rule to the generator with a narrow justification. Regression coverage checks
empty and qualified statuses, status discovery after an unrelated parenthetical,
backslash-plus-pipe escaping, and symlink exclusion.

Commands on Node 24.22.3:

- `node node_modules/vitest/vitest.mjs run scripts/test/plan-status.test.ts`
  -> PASS (12 tests).
- `npm run plan:status -- --check` -> PASS.
- `npm run check:fast` -> PASS (11/11).
- `npm run verify` -> PASS (`check` all 14 steps; coverage 16 files / 124
  tests, 86.44% statements, 80.14% branches, 86.87% functions, 88.37% lines).
- `npm run signals -- verify --set feedback` -> green (11/11).
- `npm run signals -- verify --set verification` -> green (14/14).

On head `37a3506`, 12 of 13 GitHub checks passed; Codacy identified the
status-line regex and captured row formatter. Both findings were fixed in
`a2ccfcd`. On `a2ccfcd`, all 14 GitHub checks passed, including Codacy, CodeQL,
`verify-gate`, platform/analytics jobs, and SBOM. PR #258 remains open,
mergeable, and `CLEAN`; it was not merged.

### Closeout — 2026-12-16

DOC-01…DOC-05 were already `done`, and issue #255 closed through plan 103
(DISC-01…DISC-05); only this plan's status line still read `in progress`.
Status flipped to `done` and the generated index was refreshed.

Files: `plans/091-plan-status-index.md`, `docs/plan-status.md`.

Commands:

- `npm run plan:status` → wrote `docs/plan-status.md` (103 plans).
- `npm run plan:status -- --check` → PASS (`docs/plan-status.md` is current).
- `npx vitest run scripts/test/plan-status.test.ts` → PASS (12 tests).

Risks/open questions: none; docs-only status bookkeeping, no behavior change.

## Risks / open questions

- The freshness test runs in the `tests` sensor (verification/release sets),
  not in `check:fast`; a plan edit therefore fails `verify`/CI rather than the
  fast loop. Adding it to `check:fast` would mean a new sensor registration in
  `scripts/check.ts`, `scripts/dev-harness/sensors.ts`, and `do-harness.toml`
  plus the parity test — deferred as a separate slice.
- Older plans without a recognizable status line render as `—`; that is
  deliberate, not a parse failure to fix by guessing.
- The first commit-hook run failed `scripts/dev-harness/test/sensors.test.ts`
  (`runSensor > maps exit 0 to pass`) with `durationMs` observed as -1290. The
  focused file rerun passed (17/17), and the commit retry plus push preflight
  passed. No harness code changed; monotonic timing is a separate follow-up.
