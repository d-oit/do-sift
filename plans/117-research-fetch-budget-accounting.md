# Plan 117 — Research fetch budget accounting

Status: done (2026-12-18; BUD-04). Owner: agent.

## Context

The research harness reserved `maxFetches` before a run, but the per-run fetch
limit and ledger settlement counted only successful fetches. A failed fetch
attempt did not increment `summary.fetches`. A run could therefore attempt more
than `maxFetches` external fetches when early attempts failed, and settlement
could record fewer fetches than the daily cap actually allowed.

## Scope and decisions

- Treat every started `fetchPage` call as a fetch attempt. Invalid URLs, denied
  hosts, and reused stored documents do not start a fetch and do not use the
  cap.
- Count the attempt before calling `fetchPage`. The same count controls the
  `maxFetches` loop guard and the ledger settlement `fetches` actual.
- `summary.fetches` reports the attempt count; `documentsStored` remains the
  count of stored documents.
- No new dependency, schema migration, policy change, or live call.

## Tasks

| ID     | Task                                                                                       | Method / gate                                               | Status |
| ------ | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------- | ------ |
| BUD-04 | Count failed research fetch attempts against `maxFetches` and the daily ledger with tests. | `vertical-event-slice`; `tests`, `feedback`, `verification` | done   |

## Acceptance

- A failed fetch attempt increments `fetches` and counts toward `maxFetches`.
- Once attempts reach `maxFetches`, later hits are skipped as `skippedBudget`,
  including when earlier attempts failed.
- Ledger settlement records the number of fetch attempts, including failed
  attempts.
- A regression test with failing fetches proves later hits are skipped and the
  ledger records the attempts.
- Checks pass, and evidence is recorded below.

## Evidence

### BUD-04 evidence — 2026-12-18

Files: `packages/plugins/plugin-harness-research/src/index.ts`,
`packages/plugins/plugin-harness-research/test/research-harness.pipeline.test.ts`,
`docs/deployment.md`, `CHANGELOG.md`,
`plans/117-research-fetch-budget-accounting.md`, `plans/README.md`,
`docs/plan-status.md` (generated).

- Red: `npx vitest run packages/plugins/plugin-harness-research/test/research-harness.pipeline.test.ts`
  → FAIL (1 failed, 11 passed; failed fetches left `fetches` at 0, `fetchErrors`
  at 3, and `skippedBudget` at 0).
- Focused green: `npx vitest run packages/plugins/plugin-harness-research/test`
  → PASS (4 files, 39 tests). The regression test proves two failed fetches
  reach `maxFetches = 2`, skip the later hit as `skippedBudget`, and settle
  `fetches = 2` in the usage ledger.
- `npm run check:fast` → PASS (11/11: prettier, eslint, typecheck, policy,
  staged-ts-size, tenant-scope, guardrails, skills, governance, links, deps).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run verify` → PASS (check 14/14; coverage
  test pools passed, including the security/unit pool with 16 files and 124
  tests). Chromium tests ran in CI, not locally.

Risks/open questions: `fetches` now means started fetch attempts, including
failed attempts; `documentsStored` remains the count of stored documents.
Invalid URLs, denied hosts, and reused documents do not start a fetch and do
not use the cap.

### BUD-04 docs follow-up evidence — 2026-12-18

Files: `docs/deployment.md`, `plans/117-research-fetch-budget-accounting.md`.

- PR #302 follow-up: reword the daily budget caps sentence to match
  `BudgetService.reserve` and `settle`: reservations hold the `maxFetches`
  ceiling; settlements record every started fetch attempt, including attempts
  that fail.
- `npm run check:fast` → PASS (11/11: prettier, eslint, typecheck, policy,
  staged-ts-size, tenant-scope, guardrails, skills, governance, links, deps).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run verify` → PASS (check 14/14; both
  coverage test pools passed). Chromium tests ran in CI, not locally.
- `npm run plan:status -- --check` → PASS (`docs/plan-status.md` is current).

Status: done.
