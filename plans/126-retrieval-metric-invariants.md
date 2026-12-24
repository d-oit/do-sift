# Plan 126 — Retrieval metric invariants

Status: RMI-01 done (2026-12-24). Owner: agent.

## Context

The retrieval regression gate compares per-query recall@k, reciprocal rank,
and hit rate against a versioned baseline. The math lives in
`scripts/retrieval/compare.ts` (`measureQueries`, `aggregateMetrics`,
`summarizeGroups`, and `evaluatePath`) and is covered by example-based tests,
but nothing pins its invariants: bounds, hit/rank agreement, distinct-label
recall, rank monotonicity under duplicate or unmapped hits, arithmetic-mean
aggregation, paraphrase isolation, transition symmetry, epsilon tolerance, and
aggregate floors. A refactor could silently change one of those rules while
the current fixtures still pass.

## Tasks

| ID     | Task                                                                                                          | Method / gate                   | Status |
| ------ | ------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------ |
| RMI-01 | Add recall, rank, aggregation, grouping, transition, and floor invariant tests for the retrieval metric code. | `vertical-event-slice`; `tests` | done   |

## Acceptance

- Exhaustive short hit sequences pin recall/rank bounds, hit equivalence,
  distinct-label recall, rank position, and unmapped/evidence-id accounting.
- Order, duplicate, append, prepend-unmapped, and relevance-denominator
  invariants pin recall invariance and reciprocal-rank monotonicity.
- Aggregate means are bounded, order-independent, duplication-invariant,
  monotone in component metrics, and refuse empty input.
- Paraphrase variants never change primary group means; group order is stable.
- Transition kinds, deltas, loss/improvement partitions, required failures,
  swap symmetry, epsilon noise tolerance, and each aggregate floor are pinned.
- Existing retrieval tests still pass; `check:fast`, full `verify`, and the
  dev-signal feedback and verification sets pass. No production code changes.

## Evidence

Files changed: `scripts/test/retrieval-metric-invariants.test.ts` (new),
`plans/126-retrieval-metric-invariants.md` (new), `plans/README.md`,
`docs/plan-status.md` (generated). No production code changed.

- Focused tests: `./node_modules/.bin/vitest run
scripts/test/retrieval-metric-invariants.test.ts
scripts/test/retrieval-eval.test.ts` → 2 files, 22 tests passed (6 new
  invariant tests plus 16 existing retrieval eval tests).
- Mutation checks (temporary `scripts/retrieval/compare.ts` edits, restored
  from a copy; `git diff` clean afterwards): counting duplicate hits in
  recall → 2 invariant tests failed; reciprocal-rank off by one → 2 failed;
  `EPSILON` set to 0 → 2 failed (transition tolerance and floor tolerance).
  Each mutation exited 1, so the invariants catch the changed math.
- `npm run check:fast` → PASS 11/11.
- `npm run eval:offline` → PASS (46 deterministic cases, 8/8 degradation
  scenarios); `retrieval-evidence` `passed=true` for both paths with the
  committed baseline unchanged.
- `npm run plan:status` → wrote `docs/plan-status.md` (123 plans);
  `npm run plan:status -- --check` → PASS.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run verify` → exit 0 (check 14/14 PASS;
  143 test files / 1393 tests plus 16 unit files / 127 tests; coverage
  statements 83.52%, branches 77.78%, functions 83.94%, lines 85.48%).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set feedback` →
  green (11/11 sensors).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set verification` →
  green (14/14 sensors).
- Ran under Node v26.15.1 (official tarball; the VM default is v24.22.1). Two
  real-Chromium tests skip locally under `DO_SIFT_ALLOW_BROWSER_SKIP=1` because
  the VM lacks browser system libraries; CI runs them.

## Risks / open questions

- Tests only: no change to retrieval evaluation behavior or baselines. A
  future intentional metric change must update these invariants in the same
  reviewed change.
