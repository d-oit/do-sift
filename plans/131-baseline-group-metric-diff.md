# Plan 131 — Primary and paraphrase group metrics in the baseline candidate diff

Status: done (2026-12-25; BGM-01). Owner: agent.

## Context

Plan 130 added a review diff to `npm run eval:retrieval-baseline`, but its
`metrics` section compared only the all-query means. The regression gate checks
primary queries and paraphrase variants separately. A primary loss could
therefore hide behind a paraphrase gain in the review diff while the gate
reported a group failure. Add the group means to the diff so reviewers see the
same groups the gate enforces. The baseline format and gate stay unchanged.

## Tasks

| ID     | Task                                                                                                          | Method / gate                   | Status |
| ------ | ------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------ |
| BGM-01 | Add primary and paraphrase group metric changes to the retrieval baseline candidate diff, with focused tests. | `vertical-event-slice`; `tests` | done   |

## Acceptance

- The candidate diff `metrics` section compares all-query, primary-only, and
  paraphrase-only means (`meanRecallAtK`, `meanMRR`, `meanHitRate`) for each
  path. Primary queries lack `paraphraseOf`; paraphrase variants have it.
- Group lines use `<path>.primary.<metric>` and `<path>.paraphrase.<metric>`
  labels. Existing all-query labels and delta formatting stay unchanged.
- A group metric change prints even when all-query means are unchanged, so a
  loss in one group cannot hide behind the all-query average.
- A group missing on one side prints `(none)` for that side without a numeric
  delta. Matching groups print nothing; when the path and both groups match,
  `metrics: unchanged` still prints.
- Baseline v4 schema, candidate JSON, dataset, baseline file, and the
  `eval:offline` gate stay unchanged.

## Evidence

Files changed: `scripts/retrieval/baseline.ts`,
`scripts/test/retrieval-eval.test.ts`,
`plans/131-baseline-group-metric-diff.md` (new), `plans/README.md`,
`docs/plan-status.md` (generated), `docs/quality-gate.md`,
`.agents/skills/evaluate-retrieval/SKILL.md`, `CHANGELOG.md`. No baseline or
dataset change (`git diff --exit-code` on both returned 0).

- Red run before implementation: `./node_modules/.bin/vitest run
scripts/test/retrieval-eval.test.ts` → 5 failed | 22 passed (27). The two new
  group-metric tests failed because the diff had no group lines; the earlier
  exact-output and command-flow tests failed on the new expectations.
- Focused tests after implementation: `./node_modules/.bin/vitest run
scripts/test/retrieval-eval.test.ts
scripts/test/retrieval-metric-invariants.test.ts` → 2 files, 36 tests passed.
- `npm run --silent check:fast` → PASS 11/11.
- `npm run --silent eval:offline` → PASS (58 deterministic cases, 8/8
  degradation scenarios, 0 external network calls, 0 paid model calls).
- Candidate command: `npm --silent run eval:retrieval-baseline >
/tmp/retrieval-candidate-131.json 2> /tmp/retrieval-diff-131.txt` → exit 0;
  stdout parsed as candidate JSON (14 queries per path, baseline v4) and
  stderr reported identity/metrics/queries unchanged with the expected
  `recordedAtUtc` change; baseline SHA-256 stayed unchanged.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run --silent verify` → exit 0 (check 14/14
  PASS; 143 test files / 1407 tests plus 16 unit files / 127 tests; coverage
  statements 83.52%, branches 77.78%, functions 83.94%, lines 85.48%). Two
  real-Chromium tests skip locally under `DO_SIFT_ALLOW_BROWSER_SKIP=1` because
  the VM lacks browser system libraries; CI runs them.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run --silent signals -- verify --set
feedback` → green (11/11 sensors).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run --silent signals -- verify --set
verification` → green (14/14 sensors).
- Codacy follow-up on PR #325: 4 `Variable Assigned to Object Injection Sink`
  warnings came from dynamic `metrics[path]` and `queries[path]` indexing.
  Replaced the loop with explicit bm25 and hybrid calls through
  `pushPathMetricChanges`. After the refactor: focused tests 36 passed (2
  files), `check:fast` PASS 11/11, `verify` exit 0 with the same test counts,
  and signals feedback 11/11 and verification 14/14 stayed green.
- Ran under Node v26.15.1 (official tarball; the VM default is v24.22.1).

## Risks / open questions

- The diff remains for human review only and does not replace the JSON
  candidate or the `eval:offline` gate.
