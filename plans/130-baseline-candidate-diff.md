# Plan 130 — Baseline candidate diff for review

Status: done (2026-12-25; BCD-01). Owner: agent.

## Context

`npm run eval:retrieval-baseline` prints a candidate baseline JSON file, but a
reviewer must compare two large JSON files to see what changed. Add a readable
review diff against the current baseline on stderr, so stdout remains a valid
candidate JSON file and baseline updates are easy to inspect.

## Tasks

| ID     | Task                                                                                              | Method / gate                   | Status |
| ------ | ------------------------------------------------------------------------------------------------- | ------------------------------- | ------ |
| BCD-01 | Add a readable candidate baseline diff to the `eval:retrieval-baseline` flow, with focused tests. | `vertical-event-slice`; `tests` | done   |

## Acceptance

- `npm run eval:retrieval-baseline` prints the candidate JSON to stdout and a
  review diff against `evals/baselines/retrieval-baseline.json` to stderr.
- The diff has `identity`, `metadata`, `metrics`, and `queries` sections. Each
  section lists changes as `old -> new` or reports `unchanged`.
- Aggregate metric changes show each path's old value, new value, and delta.
- Per-query changes list changed fields, added queries, and removed queries in
  deterministic path and query-id order.
- A missing, unreadable, legacy, or invalid existing baseline does not block
  candidate output; the command prints why no diff is available and still
  never writes the baseline. Dataset errors keep their existing fail behavior.
- Tests cover unchanged output, changed identity/metadata/metrics/queries,
  added and removed queries, and the command flow with an injected measurement
  that leaves the existing baseline file unchanged.

## Evidence

Files changed: `scripts/retrieval/baseline.ts`, `scripts/retrieval-baseline.ts`,
`scripts/test/retrieval-eval.test.ts`, `plans/130-baseline-candidate-diff.md`
(new), `plans/README.md`, `docs/plan-status.md` (generated),
`docs/quality-gate.md`, `.agents/skills/evaluate-retrieval/SKILL.md`,
`CHANGELOG.md`. No baseline or dataset change (`git diff --exit-code` on both
returned 0).

- Red run before implementation: `./node_modules/.bin/vitest run
scripts/test/retrieval-eval.test.ts` → 5 failed | 20 passed (25). The new
  tests failed because the diff formatter and candidate flow were stubs (one
  test also had a helper shadow, fixed before the green run).
- Focused tests after implementation: `./node_modules/.bin/vitest run
scripts/test/retrieval-eval.test.ts
scripts/test/retrieval-metric-invariants.test.ts` → 2 files, 34 tests passed.
- Candidate command: `npm --silent run eval:retrieval-baseline >
/tmp/retrieval-candidate.json 2> /tmp/retrieval-diff.txt` → exit 0; stdout
  parsed as candidate JSON (14 queries per path, baseline v4) and stderr held
  `retrieval baseline candidate diff:` with identity/metrics/queries unchanged
  and the expected `recordedAtUtc` change; baseline SHA-256 stayed unchanged.
  (`npm run eval:retrieval-baseline` adds npm's script banner to stdout in this
  environment, so docs use `npm --silent run`.)
- `npm run --silent eval:offline` → PASS (58 deterministic cases, 8/8
  degradation scenarios); `retrieval-evidence` `passed=true` for both paths.
- `npm run --silent check:fast` → PASS 11/11 after changing the skill command
  to `npm --silent run` (the skill checker read `--silent` after `npm run` as an
  unknown script name).
- `npm run --silent plan:status` → wrote `docs/plan-status.md` (127 plans);
  `npm run --silent plan:status -- --check` → PASS.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run --silent verify` → exit 0 (check 14/14
  PASS; 143 test files / 1405 tests plus 16 unit files / 127 tests; coverage
  statements 83.49%, branches 77.76%, functions 83.85%, lines 85.46%). The first
  full run failed only on new plan file Prettier formatting; formatting it and
  rerunning passed all steps.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run --silent signals -- verify --set
feedback` → green (11/11 sensors).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run --silent signals -- verify --set
verification` → green (14/14 sensors).
- Ran under Node v26.15.1. Two real-Chromium tests skip locally under
  `DO_SIFT_ALLOW_BROWSER_SKIP=1` because the VM lacks browser system libraries;
  CI runs them.

## Risks / open questions

- The diff is for human review only and does not replace the JSON candidate.
