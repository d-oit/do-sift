# Plan 128 — Primary per-query loss gate

Status: done (2026-12-25; PQL-01). Owner: agent.

## Context

Plan 127 added primary-only aggregate floors, but per-query failures still
covered only `required` queries. A non-required primary query (for example
`ambiguous-ranking` or `tokenless-question`) could lose its hit or rank while
another query improved enough to keep every aggregate and primary mean at or
above the baseline floors. The gate now fails any primary query loss
individually, not only required primaries.

## Tasks

| ID     | Task                                                                                                             | Method / gate                   | Status |
| ------ | ---------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------ |
| PQL-01 | Fail the retrieval regression gate when any primary query loses a hit or rank, with a focused non-required test. | `vertical-event-slice`; `tests` | done   |

## Acceptance

- `evaluatePath` fails when any primary query (`paraphraseOf` absent) loses its
  hit or drops recall@k or reciprocal rank beyond epsilon, even when it is not
  marked `required` and all aggregate and primary floors hold.
- `PathEvaluation` and `retrieval-evidence` expose `primaryFailures` beside
  `requiredFailures`.
- A focused invariant test and a focused runner test cover non-required primary
  hit and rank losses.
- Existing all-query floors, primary aggregate floors, baseline v4 format, and
  the frozen dataset stay unchanged.

## Evidence

Files changed: `scripts/retrieval/compare.ts`, `scripts/retrieval/run.ts`,
`scripts/test/retrieval-metric-invariants.test.ts`,
`scripts/test/retrieval-eval.test.ts`, `plans/128-primary-query-loss-gate.md`
(new), `plans/README.md`, `docs/plan-status.md` (generated),
`docs/quality-gate.md`, `.agents/skills/evaluate-retrieval/SKILL.md`,
`CHANGELOG.md`. No baseline or dataset change (`git diff --exit-code` on both
returned 0).

- Red run before implementation: `./node_modules/.bin/vitest run
scripts/test/retrieval-metric-invariants.test.ts
scripts/test/retrieval-eval.test.ts` → 6 failed | 21 passed (27). The new
  tests failed because `evaluatePath` had no `primaryFailures` and the runner
  passed non-required primary hit and rank losses.
- Focused tests after implementation: same command → 2 files, 27 tests passed
  (8 invariant tests plus 19 retrieval eval tests).
- `npm run check:fast` → PASS 11/11.
- `npm run eval:offline` → PASS (52 deterministic cases, 8/8 degradation
  scenarios); `retrieval-evidence` reported `passed=true` for both paths with
  `primaryFailures=[]` and `requiredFailures=[]`, and `primaryMetrics` equal to
  `primaryFloor` (bm25 recall 0.7916666666666666, MRR 0.8541666666666666, hit
  rate 0.9166666666666666; hybrid recall 0.8333333333333334, MRR
  0.861111111111111, hit rate 0.9166666666666666).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run verify` → exit 0 (check 14/14 PASS;
  143 test files / 1398 tests plus 16 unit files / 127 tests; coverage
  statements 83.49%, branches 77.76%, functions 83.85%, lines 85.46%).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set feedback` →
  green (11/11 sensors).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set verification` →
  green (14/14 sensors).
- `npm run plan:status` → wrote `docs/plan-status.md` (125 plans);
  `npm run plan:status -- --check` → PASS.
- Ran under Node v26.15.1 (official tarball; the VM default is v24.22.1). Two
  real-Chromium tests skip locally under `DO_SIFT_ALLOW_BROWSER_SKIP=1` because
  the VM lacks browser system libraries; CI runs them.

## Risks / open questions

- A required primary loss now fails both the required check and the primary
  check. This keeps both policies visible in the check list.
