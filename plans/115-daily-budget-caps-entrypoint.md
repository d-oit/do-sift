# Plan 115 — Daily budget caps in the server entrypoint

Status: done (2026-12-18; BUD-02). Owner: agent.

## Context

The runtime already supports `DailyCaps` through `BudgetService`, but the
packaged `apps/server` entrypoint never passes them. A paid model therefore
had only the optional per-call cost ceiling (`DO_SIFT_MODEL_MAX_COST_MICRO_USD`)
and no bound across a UTC day. `docs/deployment.md` recorded this known limit.

## Scope and decisions

- Add four env variables mapped to `DailyCaps`: input tokens, output tokens,
  search calls, and fetches, applied per owner per UTC day through the existing
  usage ledger.
- All four caps must be set together. Each value must be a non-negative integer;
  malformed, partial, negative, fractional, or non-numeric values refuse
  startup with the offending variable named.
- A paid model (`DO_SIFT_MODEL_PAID=1`) requires all four daily caps, so paid
  model calls are bounded across a day by construction.
- Wire `budgetCaps` into `createRuntime` (and the multi-tenant runtime
  resolver), update the startup budget line, tests, `.env.example`, and
  `docs/deployment.md`.
- No new dependency, schema migration, policy change, or live call.

## Tasks

| ID     | Task                                                                                            | Method / gate                                               | Status |
| ------ | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------ |
| BUD-02 | Wire per-owner daily budget caps from env into the server entrypoint; validate, test, document. | `vertical-event-slice`; `tests`, `feedback`, `verification` | done   |

## Acceptance

- All four `DO_SIFT_DAILY_MAX_*` variables parse to `DailyCaps` when set together; absent caps leave the runtime unchanged.
- Bad values (non-numeric, negative, fractional, unsafe) and partial sets fail startup, naming the variable(s).
- `DO_SIFT_MODEL_PAID=1` without all four daily caps fails startup.
- The composed entrypoint passes caps to the runtime and the ledger refuses an answer before the model call once a daily cap is spent.
- Tests, docs, `.env.example`, `CHANGELOG.md`, and `docs/plan-status.md` are updated; evidence recorded below.

## Evidence

### BUD-02 evidence — 2026-12-18

Files: `apps/server/src/config.ts`, `apps/server/src/main.ts`,
`apps/server/test/main.budget.test.ts` (new),
`apps/server/test/main.pricing.test.ts`, `docs/deployment.md`, `.env.example`,
`CHANGELOG.md`, `plans/README.md`, `plans/115-daily-budget-caps-entrypoint.md`,
`docs/plan-status.md` (generated).

- Red: `npx vitest run apps/server/test/main.budget.test.ts` → FAIL (5 failed,
  1 passed; caps were not parsed or wired).
- Focused green: `npx vitest run apps/server/test/main.budget.test.ts
apps/server/test/main.pricing.test.ts apps/server/test/main.env.test.ts` →
  PASS (3 files, 34 tests). The compose test proves a second answer is refused
  with HTTP 500 and zero additional model calls once the daily input-token cap
  is spent.
- `npm run check:fast` → PASS 11/11.
- `npm run plan:status` → wrote `docs/plan-status.md` (112 plans);
  `npm run plan:status -- --check` → PASS.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run check` → PASS 14/14 (prettier, eslint,
  typecheck, policy, staged-ts-size, tenant-scope, guardrails, skills,
  governance, links, deps, tests, evals, build).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set feedback` →
  green (11 sensors).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set verification` →
  green (14 sensors).

Implementation notes: the four env variables are
`DO_SIFT_DAILY_MAX_INPUT_TOKENS`, `DO_SIFT_DAILY_MAX_OUTPUT_TOKENS`,
`DO_SIFT_DAILY_MAX_SEARCH_CALLS`, and `DO_SIFT_DAILY_MAX_FETCHES`. They parse
as non-negative safe integers, must be set together, and are required when
`DO_SIFT_MODEL_PAID=1`. `composeApp` passes the caps to `createRuntime` and the
multi-tenant runtime resolver, so every tenant-bound runtime enforces them
per owner per UTC day. The startup budget line reports the cap values.

Risks/open questions: caps are enforced on the request ceilings reserved before
each external call and settled against actual usage afterward; provider usage
above the reserved ceiling is still recorded as an overrun (existing ledger
semantics). Caps are per owner per UTC day, not a process-wide aggregate.
Status: done.
