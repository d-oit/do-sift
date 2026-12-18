# Plan 109 — Retrieval eval duplicate text and unmapped hit evidence

Status: done (2026-12-17; RUV-01). Owner: agent.

## Context

Plan 108 recorded a residual risk: `measureQueries` maps hits to corpus IDs
through an excerpt-text map, so two corpus entries with the same text collide
and one silently displaces the other. Unmapped hits are also dropped from
`rankedEvidenceIds` without a count in the evidence, hiding retrieval hits
that did not resolve to a corpus entry.

## Tasks

| ID     | Task                                                                                                                         | Method / gate                   | Status |
| ------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------ |
| RUV-01 | Map hits by unique passage ID, record per-query `unmappedHits` in measurements/evidence and baseline v4, add tests and docs. | `vertical-event-slice`; `tests` | done   |

## Acceptance

- Duplicate corpus text entries resolve to their own corpus IDs by passage ID; both can be recalled.
- Each query measurement and `retrieval-evidence` record includes `unmappedHits`.
- Baseline validation requires a non-negative integer `unmappedHits`; committed baseline v4 includes zero counts with unchanged metrics.
- Existing mapping tests and repository fixture test still pass.

## Evidence

Files changed: `scripts/retrieval/compare.ts`, `scripts/retrieval/run.ts`,
`scripts/retrieval/baseline.ts`, `scripts/test/retrieval-eval.test.ts`,
`evals/baselines/retrieval-baseline.json`, `docs/quality-gate.md`,
`.agents/skills/evaluate-retrieval/SKILL.md`, `plans/README.md`,
`plans/109-retrieval-eval-unmapped-hits.md`, `docs/plan-status.md`.

- Red: `./node_modules/.bin/vitest run scripts/test/retrieval-eval.test.ts`
  → 7 failed | 9 passed (baseline v4, unmapped hit counts, duplicate corpus
  text mapping, and committed baseline assertions failed).
- Green: same focused tests → 16 passed.
- Candidate baseline: `./node_modules/.bin/tsx scripts/retrieval-baseline.ts`
  → exit 0; dataset digest and evaluator digests unchanged; aggregate metrics
  unchanged (`bm25` 0.75 / 0.8035714285714286 / 0.8571428571428571, `hybrid`
  0.8214285714285714 / 0.8333333333333333 / 0.9285714285714286); all 28
  per-query records have `unmappedHits: 0`; baseline v4 written from the
  candidate.
- `npm run plan:status` → wrote `docs/plan-status.md` (109 plans);
  `npm run plan:status -- --check` → PASS.
- `npm run check:fast` → PASS 11/11.
- `npm run eval:offline` → exit 0, PASS (46 deterministic cases, 8/8
  degradation scenarios); `retrieval-evidence` reported `passed=true` for both
  paths with zero unmapped actual hits.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run verify` → exit 0 (check 14/14;
  125 test files / 1248 tests plus 16 unit files / 124 tests; coverage
  statements 86.24%, branches 80.28%, functions 86.3%, lines 88.17%).
  Two real-Chromium tests skip locally under the browser-skip flag because
  the VM lacks browser system libraries; CI runs them.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set feedback` →
  green (11/11 sensors).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set verification` →
  green (14/14 sensors).

## Risks / open questions

- Baseline v3 records without `unmappedHits` now fail validation and need the
  reviewed candidate refresh; the prior baseline stays in git history.
- Unmapped hit counts are recorded in evidence but do not by themselves fail the
  gate; rank and recall changes still gate as before.
