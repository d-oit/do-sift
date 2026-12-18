# Plan 108 — Retrieval compare hit-to-ID mapping follow-up (PR #292)

Status: done (2026-12-17; RHM-01; PR #292 review follow-up). Owner: agent.

## Context

PR #292 merged the per-query retrieval regression gate. A review comment on
that PR raised two constructed edge cases in
`scripts/retrieval/compare.ts::measureQueries`:

- Duplicate hits for one relevant excerpt (`[A, A]` with relevant `[A, B]`)
  counted matching rows, giving recall 1.0 even though `B` was missing.
- Filtering out unmapped excerpts before finding the first relevant hit
  promoted a later hit to rank 1, hiding its real rank (for example 0.5).

## Tasks

| ID     | Task                                                                                  | Method / gate                   | Status |
| ------ | ------------------------------------------------------------------------------------- | ------------------------------- | ------ |
| RHM-01 | Count distinct matching evidence IDs for recall and keep ranks on the unfiltered map. | `vertical-event-slice`; `tests` | done   |

## Acceptance

- Relevant `[A, B]` with mapped hits `[A, A]` at k=2 yields `recallAtK` 0.5.
- Relevant `[A]` with hits `[unmapped, A]` yields `reciprocalRank` 0.5.
- Existing per-query gate and repository fixture tests still pass.

## Evidence

Files changed: `scripts/retrieval/compare.ts`,
`scripts/test/retrieval-eval.test.ts`,
`plans/108-retrieval-compare-hit-mapping-292.md`, `plans/README.md`,
`docs/plan-status.md`.

- Red: `./node_modules/.bin/vitest run scripts/test/retrieval-eval.test.ts`
  → 2 failed | 12 passed. Duplicate case returned `recallAtK: 1` instead of
  0.5; unmapped-first case returned `reciprocalRank: 1` instead of 0.5.
- Green: same focused tests → 14 passed (12 existing + 2 mapping regressions).
- `npm run check:fast` → PASS 11/11.
- `npm run eval:offline` → PASS (46 deterministic cases, 8/8 degradation
  scenarios); `retrieval-evidence` reported `passed: true` for both paths;
  `evals/baselines/retrieval-baseline.json` SHA-256 unchanged
  (`9c5a42bf9cd13bed4486723336b1ad94cfed14b871690199abb8477de23f2027`).
- `npm run plan:status` → wrote `docs/plan-status.md` (108 plans);
  `npm run plan:status -- --check` → PASS.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run verify` → PASS (check 14/14;
  125 test files / 1246 tests plus 16 unit files / 124 tests; coverage
  statements 86.24%, branches 80.28%, functions 86.3%, lines 88.17%).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set feedback` →
  green (11/11 sensors).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set verification` →
  green (14/14 sensors).
- Ran under Node v26.15.1 (official tarball; VM default is v24.22.1). Two
  real-Chromium tests skip locally under `DO_SIFT_ALLOW_BROWSER_SKIP=1` because
  the VM lacks browser system libraries; CI runs them.

## Risks / open questions

- The mapping still drops unmapped excerpts from `rankedEvidenceIds` so the
  stored schema remains `string[]`; rank is measured before that filter.
- PR #292 was already squash-merged with green CI before this follow-up, so
  the fix lands in a new PR instead of editing PR #292.
