# Plan 129 — Paraphrase-only retrieval aggregate floors

Status: done (2026-12-25; PAF-01). Owner: agent.

## Context

Plan 127 added primary-only aggregate floors, and plan 128 added per-query
primary failures. Aggregate floors still included paraphrase variants in the
all-query means, so a primary gain could lift the all-query means above the
baseline while a paraphrase variant lost recall, rank, or a hit. The gate now
checks paraphrase-only means against baseline paraphrase means too.

## Tasks

| ID     | Task                                                                                                                 | Method / gate                   | Status |
| ------ | -------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------ |
| PAF-01 | Add paraphrase-only aggregate floors (recall@k, MRR, hit rate) to the retrieval regression gate, with focused tests. | `vertical-event-slice`; `tests` | done   |

## Acceptance

- `evaluatePath` computes paraphrase-only metrics and floors from
  baseline-defined paraphrase queries (`paraphraseOf` present) and fails when
  any paraphrase mean drops below its baseline mean beyond epsilon.
- A primary gain that lifts all-query and primary means above their floors
  cannot mask a paraphrase recall, rank, or hit-rate loss.
- Evidence includes `paraphraseMetrics` and `paraphraseFloor` per path; existing
  all-query and primary floors and the baseline v4 format stay unchanged.
- When the baseline has paraphrase variants, missing actual paraphrase results
  fail closed. When the baseline has no paraphrase variants, both fields are
  null and no paraphrase floor check runs.
- Invariant and runner tests cover masked paraphrase losses, epsilon tolerance,
  and missing paraphrase actual results.

## Evidence

Files changed: `scripts/retrieval/compare.ts`, `scripts/retrieval/run.ts`,
`scripts/test/retrieval-metric-invariants.test.ts`,
`scripts/test/retrieval-eval.test.ts`, `plans/129-paraphrase-aggregate-floors.md`
(new), `plans/README.md`, `docs/plan-status.md` (generated),
`docs/quality-gate.md`, `.agents/skills/evaluate-retrieval/SKILL.md`,
`CHANGELOG.md`. No baseline or dataset change (`git diff --exit-code` on both
returned 0).

- Red run before implementation: `./node_modules/.bin/vitest run
scripts/test/retrieval-metric-invariants.test.ts
scripts/test/retrieval-eval.test.ts` → 3 failed | 26 passed (29). The new tests
  failed because `evaluatePath` had no paraphrase floor fields and the runner
  passed a paraphrase loss hidden by primary gains.
- Focused tests after implementation: same command → 2 files, 29 tests passed
  (9 invariant tests plus 20 retrieval eval tests).
- `npm run check:fast` → PASS 11/11.
- `npm run eval:offline` → PASS (58 deterministic cases, 8/8 degradation
  scenarios); `retrieval-evidence` reported `passed=true` for both paths with
  `paraphraseMetrics` equal to `paraphraseFloor` (bm25 recall 0.5, MRR 0.5, hit
  rate 0.5; hybrid recall 0.75, MRR 0.6666666666666666, hit rate 1) and
  `primaryFailures=[]`, `requiredFailures=[]`.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run verify` → exit 0 (check 14/14 PASS;
  143 test files / 1400 tests plus 16 unit files / 127 tests; coverage
  statements 83.52%, branches 77.78%, functions 83.94%, lines 85.48%).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set feedback` →
  green (11/11 sensors).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set verification` →
  green (14/14 sensors).
- `npm run plan:status` → wrote `docs/plan-status.md` (126 plans);
  `npm run plan:status -- --check` → PASS.
- Ran under Node v26.15.1 (official tarball; the VM default is v24.22.1). Two
  real-Chromium tests skip locally under `DO_SIFT_ALLOW_BROWSER_SKIP=1` because
  the VM lacks browser system libraries; CI runs them.

## Risks / open questions

- Paraphrase variants remain subject to aggregate floors only, not a per-query
  failure check. A single paraphrase loss can pass if the remaining paraphrase
  variants keep the paraphrase means at or above their floors.
