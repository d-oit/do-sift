# Plan 123 — Retry ceiling for the macOS capacity flake (plan 120 follow-up)

Status: done

Owner: maintainer (workflow change, see "Approval boundaries" in `AGENTS.md`).
Method: `vertical-event-slice`.

## Context

Plan 120 gave a capacity-cancelled `check-macos` an automatic retry and bounded
it at one retry per run (`MAX_RUN_ATTEMPT = 1`). The bound assumed the crunch
outlasts a single attempt; PR #315 showed it can outlast the whole ceiling.

Measured on 2026-12-22 through the Actions API, run 51141994504 (PR #315,
`pull_request`):

| Attempt | macOS job queued | Cancelled | Runner assigned | Other jobs |
| ------- | ---------------- | --------- | --------------- | ---------- |
| 1       | 18:55:04Z        | 19:10:27Z | never           | all green  |
| 2       | 19:11:06Z        | 19:26:07Z | never           | all green  |
| 3       | 19:26:32Z        | 19:41:33Z | never           | all green  |
| 4       | 19:46:36Z        | 20:01:38Z | never           | all green  |

Every attempt carried the annotation `The job was not acquired by Runner of type
hosted even after multiple attempts` with `steps: []` and GitHub's notice that
macOS arm64 jobs may queue longer under capacity constraints. So the capacity
window spanned **more than an hour**, and each attempt burned ~15 minutes of
acquisition before giving up.

The classifier behaved exactly as designed — attempt 4 was refused
(`run attempt 4 > 1; already retried`) — but the run was permanently red with
nothing to fix. The only recovery was pushing an empty commit (a fresh run at
attempt 1) or a manual `gh run rerun --failed`, the two interventions plan 120
exists to remove. The macOS job itself is untouched by PR #315 and identical to
`main`, which had passed on the same `macos-26` label at 17:21Z, so this is
capacity, not code.

Not a counter-argument: raising the bound does not weaken the gate. The macOS
check is still required, and every attempt is re-classified from scratch, so a
genuine failure is refused at attempt 2 exactly as at attempt 1.

## Tasks

| ID      | Task                                                                                                                                                                                 | Status |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| CAR2-01 | `scripts/ci-auto-retry.ts`: replace `MAX_RUN_ATTEMPT = 1` with `MAX_RETRIES = 5` (attempts 1..5 retryable, attempt 6 terminal), covering a measured window over an hour              | done   |
| CAR2-02 | `scripts/test/ci-auto-retry.test.ts`: regression for the run 51141994504 shape at attempt 4, refusal past the ceiling at run and job level, and a genuine failure on a later attempt | done   |
| CAR2-03 | `docs/ci-failure-triage.md` and the `ci-auto-retry.yml` header describe the ceiling and its evidence, plan/CHANGELOG bookkeeping and `docs/plan-status.md` regeneration              | done   |

## Acceptance

- A capacity cancellation at any attempt up to `MAX_RETRIES` is requeued; run
  51141994504 attempt 4 now qualifies.
- A genuine failure is refused at every attempt, so the relaxed bound does not
  retry a real break.
- The attempt ceiling still terminates the loop for a persistent outage; a run
  past the ceiling is refused with a logged reason.
- The macOS check is never waived.

## CAR2-01..CAR2-03 evidence — 2026-12-22

Files: `scripts/ci-auto-retry.ts`, `scripts/test/ci-auto-retry.test.ts`,
`.github/workflows/ci-auto-retry.yml` (header prose only),
`docs/ci-failure-triage.md`, `plans/123-macos-capacity-retry-ceiling.md`,
`CHANGELOG.md`, `docs/plan-status.md` (regenerated).

Commands:

- `npx vitest run scripts/test/ci-auto-retry.test.ts` → 23 passed, including the
  new `retries a capacity cancellation that already consumed earlier retries
(run 51141994504)`, `still refuses a genuine failure on a later attempt`,
  `refuses past the retry ceiling at run and job level` and `accepts the last
attempt below the ceiling`.
- `npm run check:fast` → green.
- `npm run plan:status` → regenerated the index with this plan.

Risks/open questions:

- The ceiling value (5) is a judgement, not a measurement: it covers the
  measured 66-minute window (four attempts) with margin. A crunch longer than
  ~90 minutes still ends red, which is intentional — an unbounded retry would
  hammer the API during a genuine fleet outage and hide a label retirement like
  the `macos-15-intel` one plan 121 pre-empted.
- Each retry re-runs the failed jobs, so a capacity crunch costs ~15 minutes per
  attempt either way; nothing else on the run is blocked, because `verify-gate`
  is already red.
- Not end-to-end provable locally: the first real exercise is the next capacity
  flake, visible in the retry run's own log.

Status: done
