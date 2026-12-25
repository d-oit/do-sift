# Plan 134 — Research partial fetch quota

Status: done (2026-12-25; BUD-06). Owner: agent.

## Context

The research harness reserved the full configured `maxFetches` before a run.
When an owner had fewer fetch attempts left in the UTC day than that setting,
`BudgetService.reserve` rejected the reservation with `cap-exceeded`, and the
whole research run ended with `budget-exhausted` even though some fetch quota
remained.

## Scope and decisions

- `BudgetService.reserve` accepts optional `clampFetchesToRemaining`. When
  true, the write transaction caps the reservation's fetch count at
  `min(requested fetches, remaining daily fetch quota)` and returns the
  effective reservation. The clamp is inside the transaction so concurrent
  reservations cannot both hold quota that is no longer free.
- A clamped request with a positive fetch ceiling still fails with
  `cap-exceeded` when no fetch quota remains, so an exhausted fetch cap keeps
  the existing `budget-exhausted` research behavior and makes no search or
  fetch call. Other caps remain strict and unchanged.
- The research harness passes the clamp flag, uses the returned
  `reservation.fetches` as its fetch loop limit, and settles actual fetch
  attempts (which are at most that limit).
- No new exported method, schema migration, dependency, policy change, or
  live call. The optional input field is covered by the existing
  `storage.BudgetService.reserve` tenant-scope classification.

## Tasks

| ID     | Task                                                                                  | Method / gate                                               | Status |
| ------ | ------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------ |
| BUD-06 | Reserve only the remaining daily fetch quota for research runs and cap the run at it. | `vertical-event-slice`; `tests`, `feedback`, `verification` | done   |

## Acceptance

- A research run with fewer fetches left today than `maxFetches` reserves only
  the remaining fetch quota, stores up to that count, skips later hits as
  `skippedBudget`, and settles actual fetches at or below the reservation.
- The fetch ledger rows show the clamped reservation and the actual settlement.
- With zero fetch quota left, research still refuses with `cap-exceeded` before
  any search or fetch call.
- Non-clamped reservations keep strict cap checks.
- Storage, harness, runtime, and security tests cover the behavior.
- Checks pass, and evidence is recorded below.

## Evidence

### BUD-06 evidence — 2026-12-25

Files: `packages/storage/src/budget.ts`,
`packages/storage/test/budget.test.ts`,
`packages/plugins/plugin-harness-research/src/index.ts`,
`packages/plugins/plugin-harness-research/test/research-harness.pipeline.test.ts`,
`packages/server/test/runtime.test.ts`, `tests/security/budget.test.ts`,
`docs/deployment.md`, `docs/api.md`, `CHANGELOG.md`, `plans/README.md`,
`plans/134-research-partial-fetch-quota.md`, `docs/plan-status.md`
(generated).

- Red: `npx vitest run packages/storage/test/budget.test.ts
packages/plugins/plugin-harness-research/test/research-harness.pipeline.test.ts
packages/server/test/runtime.test.ts` → FAIL (3 failed | 38 passed; each new
  regression failed with `cap-exceeded`). `npx vitest run -c
vitest.unit.config.ts tests/security/budget.test.ts` → FAIL (1 failed | 6
  passed; the clamped-cap test failed with `cap-exceeded`).
- Focused green: the same package command → PASS (3 files, 41 tests); the
  security command → PASS (1 file, 7 tests). Tests cover clamping an open fetch
  reservation to the remaining quota, refusing clamped requests at zero
  remaining quota, strict non-clamped checks, research reserving and settling
  only the remaining quota, runtime runs with partial and zero quota left, and
  the security cap ceiling for clamped reservations.
- `npm run check:fast` → PASS 11/11 (prettier, eslint, typecheck, policy,
  staged-ts-size, tenant-scope, guardrails, skills, governance, links, deps).
  The first run failed only on Prettier formatting of the new plan file;
  formatted with `npx prettier --write plans/134-research-partial-fetch-quota.md`
  and reran.
- `npm run plan:status` → wrote `docs/plan-status.md` (131 plans);
  `npm run plan:status -- --check` → PASS.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run verify` → PASS (check 14/14; test pool
  143 files / 1419 tests; unit pool 16 files / 128 tests; coverage statements
  83.56%, branches 77.86%, functions 83.94%, lines 85.51%). Two real-Chromium
  tests skip locally with the skip flag; CI runs them.
- Dev signals: `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set
feedback` → green (11/11); `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals --
verify --set verification` → green (14/14); `npm run signals -- status --set
verification` → green, halted: none.
- The same signals commands are rerun after this evidence edit on the final
  tree: feedback green (11/11), verification green (14/14), status green,
  halted: none.

Risks/open questions: none. When no fetch quota remains, research still
refuses with `budget-exhausted` before search or fetch, matching the documented
cap-exhaustion behavior. Concurrent clamped reservations serialize inside the
ledger write transaction.

## Risks / open questions

- none
