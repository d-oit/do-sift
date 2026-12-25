# Plan 132 — Guarded apply command for retrieval baseline candidates

Status: done (2026-12-25; BCA-01). Owner: agent.

## Context

Plan 130 and plan 131 made `npm run eval:retrieval-baseline` print a
reviewable candidate JSON file and a diff against the current baseline. A
reviewer still had to copy the candidate over
`evals/baselines/retrieval-baseline.json` by hand. Add a separate guarded
apply command that validates the saved candidate, re-measures the frozen
dataset to confirm the candidate still matches, shows the diff, and writes
the baseline atomically only with an explicit `--apply` flag. The
`eval:retrieval-baseline` command stays read-only.

## Tasks

| ID     | Task                                                                                                                                | Method / gate                   | Status |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------ |
| BCA-01 | Add a guarded retrieval baseline candidate apply command with validation, re-measure confirmation, atomic write, and focused tests. | `vertical-event-slice`; `tests` | done   |

## Acceptance

- `npm --silent run eval:retrieval-baseline:apply -- <candidate.json>` reads
  a saved candidate, validates it with `validateBaseline`, re-measures the
  frozen dataset, and confirms the saved candidate matches the fresh
  measurement on every field except `recordedAtUtc`. Metrics allow the
  existing epsilon tolerance; queries compare by sorted query ID.
- A missing, unreadable, malformed, legacy, or invalid saved candidate fails
  with a clear reason before measurement or writing. Measurement, dataset, and
  re-measure mismatch errors fail without writing the baseline.
- The command prints the review diff against the current baseline (or why no
  diff is available) and does not write the baseline without `--apply`. With
  `--apply`, it writes the saved candidate JSON through a unique temp file in
  the baseline directory and renames it into place, leaving no temp file
  behind.
- Unknown arguments and a missing candidate path print usage and exit 1.
- `eval:retrieval-baseline` keeps its read-only behavior. Baseline v4 schema,
  candidate JSON shape, dataset, and the `eval:offline` gate stay unchanged.

## Evidence

Files changed: `scripts/retrieval/baseline.ts`, `scripts/retrieval-baseline.ts`,
`scripts/retrieval-baseline-apply.ts` (new),
`scripts/test/retrieval-eval.test.ts`, `package.json`,
`plans/132-baseline-candidate-apply.md` (new), `plans/README.md`,
`docs/plan-status.md` (generated), `docs/quality-gate.md`,
`.agents/skills/evaluate-retrieval/SKILL.md`, `CHANGELOG.md`. No baseline or
dataset change.

- Red run before implementation: `./node_modules/.bin/vitest run
scripts/test/retrieval-eval.test.ts` → failed suite because
  `scripts/retrieval-baseline-apply.js` did not exist yet.
- Focused tests after implementation: `./node_modules/.bin/vitest run
scripts/test/retrieval-eval.test.ts
scripts/test/retrieval-metric-invariants.test.ts` → 2 files, 42 tests passed
  (33 in retrieval-eval, 9 invariants). One message grammar fix ("a invalid"
  → "an invalid baseline") was made before the green focused run; the final
  focused run after formatting passed 42 tests.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run --silent check:fast` → PASS 11/11.
- `npm run --silent eval:offline` → PASS (58 deterministic cases, 8/8
  degradation scenarios, 0 external network calls, 0 paid model calls).
- Command-line checks: `npm --silent run eval:retrieval-baseline >
/tmp/retrieval-candidate-132.json 2> /tmp/retrieval-diff-132.txt` → exit 0,
  candidate JSON parsed with 14 queries per path. `npm --silent run
eval:retrieval-baseline:apply -- /tmp/retrieval-candidate-132.json >
/tmp/retrieval-apply-dry-132.txt` → exit 0, empty stderr, printed the diff
  (identity/metrics/queries unchanged, expected `recordedAtUtc` change) and
  `dry run; baseline not written; pass --apply`. Missing path (`-- --apply`) and
  unknown flag (`--force`) both exited 1 with usage. Baseline SHA-256 stayed
  unchanged.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run --silent verify` → exit 0 (check 14/14
  PASS; 143 test files / 1413 tests plus 16 unit files / 127 tests; coverage
  statements 83.49%, branches 77.76%, functions 83.85%, lines 85.46%). Two
  real-Chromium tests skip locally under `DO_SIFT_ALLOW_BROWSER_SKIP=1` because
  the VM lacks browser system libraries; CI runs them.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm --silent run signals -- verify --set
feedback` → green (11/11 sensors). `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm --silent
run signals -- verify --set verification` → green (14/14 sensors).
- `npm --silent run plan:status` → wrote `docs/plan-status.md` (129 plans);
  `npm --silent run plan:status -- --check` → PASS.
- Ran under Node v26.15.1 (official tarball; the VM default is v24.22.1).

## Risks / open questions

- The apply command writes the saved candidate, not a fresh measurement; the
  re-measure confirmation guards against stale or edited candidates but does
  not replace human diff review.
