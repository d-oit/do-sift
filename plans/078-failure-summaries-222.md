# Plan 078 — Advisory failure summaries from CI (#222)

Status: done (2026-11-29, PRs #232 + #233; probe #234). Owner: maintainer.

Plan 075 shipped the six-category failure classifier
(`scripts/ci-diagnostics.ts`) and the triage policy but deliberately did not
touch workflows (workflow edits were owner-gated then; the session goal of
2026-11-29 authorizes them — precedent PR #218). This slice wires the
classifier into the one place failures are actually seen: the CI run itself.

## Task IDs

| ID    | Task                                                                                                                                                                                                      | Status                                                                                                                                |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| FS-01 | `scripts/ci-summary.ts`: sanitize captured step output (redact credential-looking `key=value` / `--key value` forms), classify, render advisory markdown for `$GITHUB_STEP_SUMMARY`                       | done                                                                                                                                  |
| FS-02 | ci.yml `check` job: the verify step captures its log (`npm run verify 2>&1                                                                                                                                | tee verify-output.log`under`shell: bash`+ pipefail) and an`if: failure()` step appends the advisory classification to the job summary | done |
| FS-03 | `scripts/ci-contract.ts`: `requires` matching relaxed to substring so the wrapped verify command still satisfies the #180 contract; forbids stay exact; parser now captures named-step `run:` at indent 8 | done                                                                                                                                  |

## Decision notes

- **Linux `check` job only.** It is the job behind `verify-gate`; widening to
  windows/macos is mechanical once the pattern proves itself. Keep the slice
  small.
- **`shell: bash` for pipefail.** GitHub's explicit `bash` runs with `-eo
pipefail`, so a failing `verify` (not `tee`) decides the step's outcome.
- **Capture by tee, not by GitHub log APIs.** A later step cannot read prior
  step logs; capturing stdout+stderr to the gitignored `verify-output.log`
  (`*.log` is already ignored) keeps everything hermetic and local.
- **`|| true` on the classification step.** It runs inside a failure path;
  a second failure there would only add noise to a run that already failed.
- The summary always carries `advisory: true` framing and the triage policy
  pointer — it can never present itself as an authoritative verdict (plan
  075's invariant).

## Evidence

- Acceptance probe (PR #234, closed unmerged): intentional typecheck failure →
  `check` failed, the classification step ran (conclusion success) and emitted
  the advisory block; reproduced locally against the same failure class:
  category `unknown` (advisory: true) plus the read-the-raw-log / do-not-retry
  suggestion — the honest result for a TS type error under the taxonomy.
  `verify-gate` failed, merge BLOCKED.
- `do-harness verify --record --set verification --task 3` — 12/12 sensors
  PASS, exit 0 (re-recorded after the review fixes).
- PR #232 review findings (all three verified valid, fixed on this branch):
  1. requires matching is now canonicalized-exact (pipeline wrapper stripped) —
     `npm run verify:fast` can no longer satisfy `npm run verify`; forbids
     use the same canonicalization so wrapping cannot bypass them either.
  2. redaction extends to end of line — `Authorization: Bearer <tok>` no
     longer survives as `Authorization: Bearer`.
  3. the classification step is scoped to `failure() && steps.verify.outcome ==
'failure'` — a later step failing (e.g. evals:dashboard) can no longer
     mislabel a green verify log; later failures keep GitHub's own step UI.
- `npx vitest run scripts/test/ci-contract.test.ts scripts/test/ci-summary.test.ts`
  — 22/22 after the fixes (fast-alias rejection + wrapped-command acceptance +
  Bearer-scheme redaction added).
- `npx vitest run scripts/test/ci-contract.test.ts scripts/test/ci-summary.test.ts`
  — 20/20 (10 contract incl. named-step `run:` capture + wrapped verify,
  10 summary: redaction of `OPENROUTER_API_KEY=...` / `--api-key ...` /
  `token: ...`, advisory framing, test-regression and native-install
  classification, honest no-log behavior).
- `npx tsx scripts/ci-contract.ts` — PASS on the edited ci.yml.
- `npm run check:fast`, `npm run signals -- verify --set feedback` — green.
- `do-harness verify --record --set verification --task <n>` — PASS (record
  below at handoff).
