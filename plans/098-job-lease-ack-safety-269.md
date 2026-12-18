# Plan 098 — Job lease expiry and stale acknowledgement safety (#269)

Status: done (2026-12-13; JOB-01). Owner: maintainer.

## Context

`JobQueue.leaseNext` increments `attempts` without checking the retry cap when
reclaiming an expired lease. `complete` and `fail` accept queued or leased jobs
without identifying which lease is acknowledging the job; a stale worker can
therefore change a later attempt's state. The API has no production callers;
current call sites are storage and cross-tenant tests.

## Scope and decisions

- Treat a lease as expired when `lease_until <= now`. At the exact deadline,
  the old worker cannot acknowledge and another worker may claim.
- In the existing write transaction, dead-letter all expired jobs already at
  `maxAttempts`, clear their leases, record a fixed bounded expiry reason, then
  claim the next eligible queued or expired job below the cap.
- Make `complete` and `fail` worker acknowledgements only. Require the attempt
  number returned by `leaseNext`, and atomically match tenant, owner, job id,
  leased state, attempt, and an unexpired lease. Stale/late acknowledgements
  reject without changing the current lease. No separate administrative
  transition API is justified by existing callers.
- This is a breaking TypeScript API change; update every current caller and
  document signatures and deadline/retry semantics. No schema migration.

## Sources

- [SQLite transactions](https://www.sqlite.org/lang_transaction.html): a write
  transaction serializes database writers; keep expiry handling and selection
  within the existing atomic claim transaction.
- [Turso transaction guidance](https://docs.turso.tech/sql-reference/statements/transactions):
  multi-statement transactions commit or roll back as one unit; acknowledgements
  use one conditional update so the state predicate and mutation are atomic.

## Tasks

| ID     | Task                                                                                                    | Method / gate                                                                  | Status |
| ------ | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------ |
| JOB-01 | Enforce retry caps on lease expiry; make completion/failure acknowledgements attempt-scoped and atomic. | `vertical-event-slice`; `tests`, `evals`, `skills`, `feedback`, `verification` | done   |

## Ordered subtasks

1. Add failing tests for the two-attempt crash timeline, exact deadline,
   stale completion/failure, one successful current acknowledgement,
   concurrent claimers, and tenant/owner scoping.
2. Enforce expiry-at-cap dead-lettering and claim the next eligible job in the
   write transaction; change worker acknowledgements to atomic attempt checks.
3. Migrate all current callers and document the breaking API and lease rules.
4. Run focused tests, first-party feedback, and task-scoped upstream feedback
   and verification; record evidence and advance the task only on green gates.

## Acceptance

- With `maxAttempts: 2` and `leaseMs: 10`, crashes at `t=0`, `t=11`, and
  `t=22` leave the first job dead at two attempts with a fixed bounded expiry
  reason; `leaseNext` at `t=22` returns the second queued job.
- An attempt-1 complete or fail after attempt 2 is leased rejects and leaves
  attempt 2 unchanged. The current attempt can complete once; repeated or
  expired acknowledgements reject.
- At the exact `leaseUntil`, the old attempt is expired and the job can be
  reclaimed. Concurrent claimers never receive the same lease. Explicit fail
  retry/dead-letter behavior and tenant/owner isolation remain correct.
- All worker API callers pass the claimed attempt. Architecture docs describe
  the API migration; no schema change is made.

## Evidence

### JOB-01 evidence

Files: `packages/storage/src/jobs.ts`, `packages/storage/test/jobs.test.ts`,
`tests/security/cross-tenant.test.ts`, `docs/architecture/README.md`,
`CHANGELOG.md`, `plans/098-job-lease-ack-safety-269.md`, and `plans/README.md`.

Commands and results:

- Red regression run: `npx vitest run packages/storage/test/jobs.test.ts tests/security/cross-tenant.test.ts` exposed the retry-cap and stale-ack failures; concurrency fixture recovery is recorded in do-harness trace 10.
- `npx vitest run packages/storage/test/jobs.test.ts` — 10 passed.
- `npx vitest run --config vitest.unit.config.ts tests/security/cross-tenant.test.ts` — 9 passed.
- `npm run signals -- verify --set feedback` — green, all 11 sensors.
- `do-harness verify --only tests --record --task 17` — pass; `--only evals` and `--only skills` — pass.
- `do-harness verify --record --set verification --task 17 --jobs 1` — all 14 sensors passed; parallel test-sensor timeout and serial recovery are recorded in trace 12.
- `npm run check` — all 14 steps passed, including tests, evals, and build.
- `gh api repos/d-o-hub/do-harness/releases/latest` and `do-harness --version` — latest and installed version both v0.11.0.
- Official-source web search confirmed the SQLite and Turso transaction documentation linked above.

Risks/open questions: No schema change or production `JobQueue` callers. The
do-harness v0.11.0 documentation states `jobs` defaults to 1; upstream issue
#65 already covers parallel-sensor execution. No upstream issue was warranted:
the timeout was local to INV-001, where multiple child processes shared a
30-second Vitest outer budget. Plan 099 raises only that outer budget to
60 seconds and keeps child-process caps intact. The global status is refreshed
after plan 099's evidence is recorded.
Status: done.
