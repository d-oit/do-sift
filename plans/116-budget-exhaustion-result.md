# Plan 116 — Budget exhaustion results

Status: done (2026-12-18; BUD-03). Owner: agent.

## Context

Plan 115 wired daily budget caps into the server entrypoint, but a refused
reservation escaped the answer path as a generic HTTP 500. `docs/api.md`
already promised that budget exhaustion gives degraded or evidence-only output,
not an HTTP error. The research path also reported a generic
`research failed` stream error and an HTTP 500 operational receipt.

## Scope and decisions

- `/api/answer` returns HTTP 200 with an evidence-only answer and
  `degradationReason: "budget-exhausted"`. It makes no model call, stores no
  cache key (so the question can use the model after the UTC-day reset), and
  marks the request completed.
- `/api/research` ends its SSE stream with `event: error`,
  `message: "daily budget exhausted"`, and `code: "budget-exhausted"`. It makes
  no search or fetch call and no longer counts the handled refusal as a 500
  server error.
- No new dependency, schema migration, policy change, or live call.

## Tasks

| ID     | Task                                                                                      | Method / gate                                               | Status |
| ------ | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------ |
| BUD-03 | Return clear documented budget-exhausted results on answer and research paths with tests. | `vertical-event-slice`; `tests`, `feedback`, `verification` | done   |

## Acceptance

- Answer budget refusal returns HTTP 200 evidence-only with
  `degradationReason: "budget-exhausted"`, zero model calls, and no cache entry.
- Research budget refusal returns the typed SSE error event with
  `code: "budget-exhausted"`, zero search or fetch calls, and no 500 receipt.
- Tests, `docs/api.md`, `docs/deployment.md`, `CHANGELOG.md`, `plans/README.md`,
  and `docs/plan-status.md` are updated; evidence recorded below.

## Evidence

### BUD-03 evidence — 2026-12-18

Files: `packages/server/src/answer.ts`,
`packages/server/src/answer-contracts.ts`,
`packages/server/src/server.ts`, `packages/server/src/server-contracts.ts`,
`packages/server/src/metrics.ts`, `packages/server/test/answer.core.test.ts`,
`packages/server/test/runtime.test.ts`,
`packages/server/test/server.research.test.ts`,
`apps/server/test/main.budget.test.ts`, `tests/security/budget.test.ts`,
`docs/api.md`, `docs/deployment.md`, `CHANGELOG.md`, `plans/README.md`,
`plans/116-budget-exhaustion-result.md`, `docs/plan-status.md` (generated).

- Focused green: `npx vitest run packages/server/test/answer.core.test.ts
packages/server/test/runtime.test.ts packages/server/test/server.research.test.ts
apps/server/test/main.budget.test.ts` → PASS (4 files, 56 tests). Tests cover
  the evidence-only `budget-exhausted` answer, zero model calls, no cache entry,
  the typed research SSE error, zero search/fetch calls, and zero stored evidence.
- Security regression green: `npx vitest run -c vitest.unit.config.ts
tests/security/budget.test.ts` → PASS (6 tests; repeated answers return
  evidence-only `budget-exhausted`, keep one model call, and add no open
  reservations or extra settlements).
- `npm run check:fast` → PASS (11/11: prettier, eslint, typecheck, policy,
  staged-ts-size, tenant-scope, guardrails, skills, governance, links, deps).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run check` → PASS (14/14: all fast checks
  plus tests, evals, build).
- `npm run plan:status` → wrote `docs/plan-status.md` (113 plans);
  `npm run plan:status -- --check` → PASS.

Risks/open questions: the research request row is recorded as `failed` (no
search ran); the SSE response status remains 200 because the stream starts
before the run executes, and the terminal error event carries the stable code.
Status: done.
