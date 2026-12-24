# Plan 127 — Primary-only retrieval aggregate floors

Status: done (2026-12-24; PRF-01). Owner: agent.

## Context

`evaluatePath` checked aggregate floors only over all queries, including
paraphrase variants. A paraphrase gain could raise the all-query mean above the
baseline floor while a primary query lost recall, rank, or a hit. Required
queries fail individually, but a loss on a non-required primary query could pass
the aggregate gate when a paraphrase recovered the all-query mean.
`grouped.primary` reported primary-only means but no check enforced them.

## Tasks

| ID     | Task                                                                                                                               | Method / gate                   | Status |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------ |
| PRF-01 | Add primary-only aggregate floor checks (recall@k, MRR, hit rate) to the retrieval regression gate, with unit and invariant tests. | `vertical-event-slice`; `tests` | done   |

## Acceptance

- `evaluatePath` computes primary-only metrics and floors from baseline-defined
  primary queries (`paraphraseOf` absent) and fails when any primary mean drops
  below its baseline mean beyond epsilon.
- A paraphrase gain that lifts all-query means above the baseline all-query
  floors cannot mask a primary recall, rank, or hit-rate loss.
- Evidence includes `primaryMetrics` and `primaryFloor` per path; existing
  all-query floors and the baseline v4 format stay unchanged.
- Empty primary actual results or a baseline with no primary queries fail
  closed.
- Invariant tests pin paraphrase isolation of primary floors, epsilon
  tolerance, masked-loss detection, and empty-primary refusal.

## Evidence

Files changed: `scripts/retrieval/compare.ts`, `scripts/retrieval/run.ts`,
`scripts/test/retrieval-metric-invariants.test.ts`,
`scripts/test/retrieval-eval.test.ts`, `plans/127-primary-retrieval-floors.md`
(new), `plans/README.md`, `docs/plan-status.md` (generated),
`docs/quality-gate.md`, `.agents/skills/evaluate-retrieval/SKILL.md`,
`CHANGELOG.md`. No baseline or dataset change.

- Red run before implementation: `./node_modules/.bin/vitest run
scripts/test/retrieval-metric-invariants.test.ts
scripts/test/retrieval-eval.test.ts` → 3 failed | 22 passed. The three new
  tests failed: `evaluatePath` had no primary floor fields, and the runner
  passed a primary recall loss that a paraphrase gain lifted above the
  all-query floor.
- Focused tests after implementation: same command → 2 files, 25 tests passed
  (7 invariant tests plus 18 retrieval eval tests).
- `npm run check:fast` → PASS 11/11.
- `npm run eval:offline` → PASS (52 deterministic cases, 8/8 degradation
  scenarios); `retrieval-evidence` reported `passed=true` for both paths with
  `primaryMetrics` equal to `primaryFloor` on the unchanged baseline (bm25
  recall 0.7916666666666666, MRR 0.8541666666666666, hit rate
  0.9166666666666666; hybrid recall 0.8333333333333334, MRR 0.861111111111111,
  hit rate 0.9166666666666666); `evals/baselines/retrieval-baseline.json`
  unchanged in git.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run verify` → exit 0 (check 14/14 PASS;
  143 test files / 1396 tests plus 16 unit files / 127 tests; coverage
  statements 83.53%, branches 77.8%, functions 83.94%, lines 85.48%).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set feedback` →
  green (11/11 sensors).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set verification` →
  green (14/14 sensors).
- `npm run plan:status` → wrote `docs/plan-status.md` (124 plans);
  `npm run plan:status -- --check` → PASS.
- Ran under Node v26.15.1 (official tarball; the VM default is v24.22.1). Two
  real-Chromium tests skip locally under `DO_SIFT_ALLOW_BROWSER_SKIP=1` because
  the VM lacks browser system libraries; CI runs them.

## Risks / open questions

- No baseline format change: the primary floor is derived from the baseline's
  per-query records, which baseline validation already requires to reproduce the
  recorded aggregate metrics.
- Intentional rank changes still require a reviewed baseline update; the new
  primary floors make that review stricter for primary queries.
