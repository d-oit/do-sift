# Plan 133 — Budget reservation expiry and settlement race

Status: done (2026-12-25; BUD-05). Owner: agent.

## Context

`BudgetService.settle` called `expireDue` before reading the target
reservation. A slow answer or research run whose reservation deadline passed
(30 seconds) was therefore flipped to `expired`, and settlement threw
`reservation-not-open`. The actual usage was lost: the answer failed after the
model call, and the research run failed after storing evidence.

## Scope and decisions

- `settle` must not expire the reservation it is settling. It may still expire
  other overdue holds.
- A reservation in `open` or `expired` state can settle: write the settlement
  row with actual usage and flip the reservation to `settled` in one
  transaction.
- Expiry still releases the cap hold so crashed workers cannot block the day.
  Late settlement records actual usage against the cap honestly. It can push
  held usage above the cap, as overruns already can (reported, never hidden).
- An already-settled reservation still refuses a second settle with
  `reservation-not-open`. Unknown and cross-owner reservations still refuse
  with `unknown-reservation`.
- No new dependency, schema migration, policy change, or live call.

## Tasks

| ID     | Task                                                                                            | Method / gate                                               | Status |
| ------ | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------ |
| BUD-05 | Settle reservations after their deadline passed instead of failing with `reservation-not-open`. | `vertical-event-slice`; `tests`, `feedback`, `verification` | done   |

## Acceptance

- A reservation whose deadline passed (still open or already marked expired)
  settles with its actual usage and becomes settled.
- Double settlement is still refused.
- A slow answer (model call over the reservation deadline) completes, marks
  the request completed, and records the actual token usage.
- A slow research run (fetch over the reservation deadline) completes and
  records the actual fetch count.
- A security regression test proves late settlement of an expired reservation
  records actual usage and holds it against the daily cap.
- Checks pass, and evidence is recorded below.

## Evidence

### BUD-05 evidence — 2026-12-25

Files: `packages/storage/src/budget.ts`,
`packages/storage/test/budget.test.ts`,
`packages/server/test/answer.core.test.ts`,
`packages/plugins/plugin-harness-research/test/research-harness.pipeline.test.ts`,
`tests/security/budget.test.ts`, `docs/deployment.md`, `CHANGELOG.md`,
`plans/README.md`, `plans/133-budget-reservation-settlement-race.md`,
`docs/plan-status.md` (generated).

- Red: `npx vitest run packages/storage/test/budget.test.ts
packages/server/test/answer.core.test.ts
packages/plugins/plugin-harness-research/test/research-harness.pipeline.test.ts`
  → FAIL (3 files, 5 failed | 49 passed; all failed with
  `reservation-not-open`). `npx vitest run -c vitest.unit.config.ts
tests/security/budget.test.ts` → FAIL (1 failed | 5 passed; same error).
- Focused green: the same package command → PASS (3 files, 54 tests); the
  security command → PASS (1 file, 6 tests). Tests cover late settlement of an
  open reservation, an expired reservation, a reservation whose hold was
  released by a competing reserve, a slow answer model call, a slow research
  fetch, and cap holding plus double-settle refusal after late settlement.
- `npm run check:fast` → PASS 11/11 (prettier, eslint, typecheck, policy,
  staged-ts-size, tenant-scope, guardrails, skills, governance, links, deps).
- `npm run plan:status` → wrote `docs/plan-status.md` (130 plans after the
  branch merge);
  `npm run plan:status -- --check` → PASS.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run verify`: the first run failed only on
  stale `docs/plan-status.md` (new plan file); after regenerating the index →
  PASS (check 14/14; test pool 143 files / 1410 tests; unit pool 16 files /
  127 tests; coverage statements 83.49%, branches 77.78%, functions 83.85%,
  lines 85.46%). Two real-Chromium tests skip locally with the skip flag; CI
  runs them.
- Dev signals: `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set
feedback` → green (11/11); `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals --
verify --set verification` → green (14/14); `npm run signals -- status --set
verification` → green, halted: none.
- Branch sync: `main` advanced with plan 132 (`caf4317`); merged `main` into
  the branch and renumbered this plan to 133. Re-ran checks on the merged tree:
  `npm run check:fast` → PASS 11/11; `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run
verify` → PASS (check 14/14; test pool 143 files / 1416 tests; unit pool 16
  files / 127 tests; coverage statements 83.53%, branches 77.82%, functions
  83.94%, lines 85.48%).

Risks/open questions: see below. Late settlement records actual usage but can
push held usage above the cap when a competing reservation already opened
after expiry; overruns are reported, never hidden. The 30-second reservation
deadline is still shorter than the 60-second default model timeout; a longer
deadline or renewal is a separate follow-up.

## Risks / open questions

- Late settlement can add actual usage after expiry released the hold, so a
  new reservation may already be open. The ledger records the usage honestly
  and reports overruns, but the daily cap is checked against held usage at
  reservation time, not as a hard stop on in-flight calls. This matches the
  existing overrun semantics.
- The reservation deadline (30 seconds) is still shorter than the default model
  timeout (60 seconds). Slow calls now settle and record usage; they may allow
  overlapping reservations between expiry and settlement. A longer deadline or
  reservation renewal is a separate follow-up.
