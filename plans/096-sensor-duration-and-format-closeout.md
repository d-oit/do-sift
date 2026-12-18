# Plan 096 — Sensor duration and formatting closeout

Status: done (2026-12-13; DUR-01). Owner: maintainer.

## Context

At task start, `runSensor` measured elapsed time as `Date.now() - start`.
Wall-clock adjustments can move `Date.now()` backward, producing a negative
`durationMs`; the event schema correctly rejects values below zero, which can
abort feedback or verification before a receipt is written. Plans 087 and 089
also had Prettier-only diffs that kept the format sensor halted.

## Tasks

| ID     | Task                                                                                       | Method / gate                                                         | Status |
| ------ | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- | ------ |
| DUR-01 | Measure sensor durations monotonically and resolve the two pre-existing plan-format diffs. | `vertical-event-slice`; `tests`, `format`, `feedback`, `verification` | done   |

## Acceptance

- A regression test demonstrates that a backward wall-clock adjustment cannot
  produce a negative sensor duration; durations remain integer milliseconds.
- Sensor run execution and existing event schema contracts remain unchanged.
- `plans/087-do-harness-release-logic.md` and
  `plans/112-policy-enforcement-254.md` receive only the whitespace/table
  formatting changes emitted by Prettier; no plan content is altered.
- The focused test and required first-party feedback and verification gates
  pass, with evidence recorded below.

## Evidence

### DUR-01 evidence

Files: `scripts/dev-harness/sensors.ts`,
`scripts/dev-harness/test/sensors.test.ts`,
`scripts/dev-harness/test/harness-config.test.ts`,
`plans/087-do-harness-release-logic.md`,
`plans/112-policy-enforcement-254.md`, `plans/094-rendered-prompt-budget-267.md`,
`plans/095-agent-skill-workflow.md`, `plans/096-sensor-duration-and-format-closeout.md`,
`plans/README.md`.

Commands:

- `npx vitest run scripts/dev-harness/test/sensors.test.ts` before the fix
  → regression failed with `durationMs = -1`.
- `npx vitest run scripts/dev-harness/test/sensors.test.ts scripts/dev-harness/test/harness-config.test.ts`
  → 2 files, 22 tests passed.
- `npm run signals -- verify --set verification` before removing the obsolete
  version-wording test → the `tests` sensor failed because
  `harness-config.test.ts` asserted that living docs contain `v0.8.0`; after
  deleting that stale assertion, the full verification run passed.
- `npm run signals -- errors clear --sensor format` → strike cleared after
  the two plan files were formatted and the targeted Prettier checks passed.
- `npm run signals -- verify --set feedback` → green; all 11 sensors passed.
- `npm run signals -- verify --set verification` → green; all 13 sensors
  passed, including tests, evals, and build.
- `do-harness verify --record --set feedback --task 15 --output /tmp/do-harness-DUR-01-feedback-final.json --strict`
  → all feedback sensors passed.
- `do-harness verify --record --set verification --task 15 --output /tmp/do-harness-DUR-01-verification.json --strict`
  → all verification sensors passed.
- `do-harness task done 15` → DUR-01 task complete.

Design: `runSensor` uses `performance.now()` from `node:perf_hooks` and rounds
the elapsed high-resolution milliseconds to the integer required by the event
schema. The regression test moves `Date.now()` backward and confirms the
duration is nonnegative, integral, and independent of wall-clock time.
Removed the obsolete exact-version wording test from
`harness-config.test.ts`; it pinned all living docs to v0.8.0 and failed after
the official guidance was correctly updated.

Sources: [Node.js `performance.now()` documentation](https://nodejs.org/api/perf_hooks.html#performancenow);
[do-harness CLI reference](https://github.com/d-o-hub/do-harness/blob/v0.11.0/docs/cli.md).

Risks/open questions: `performance.now()` reports elapsed high-resolution
milliseconds, rounded to integer milliseconds for the stable schema contract.
The installed upstream binary is v0.11.0 but warns it predates the current
workspace revision; all task-scoped upstream sensors passed.
Status: done.
