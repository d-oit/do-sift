# Plan 084 — CI-side evidence artifacts (issue #230)

| ID    | Task                                                               | Status | Evidence                                                                                                                                                                                                         |
| ----- | ------------------------------------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EV-01 | Upload harness receipts + captured verify log from the `check` job | done   | `ci.yml` "record verification receipts" (`npm run signals -- verify --set verification --actor ci`, `if: always()`) + "upload run evidence" (verify-output.log, `.do-harness/`, retention 14d, `if: always()`)   |
| EV-02 | Upload a machine-readable coverage summary on main pushes          | done   | `vitest.config.ts` reporter `json-summary` added; `ci.yml` "upload coverage summary" (`coverage/coverage-summary.json`, main-branch pushes only, retention 30d)                                                  |
| EV-03 | Release candidate artifact becomes an evidence bundle              | done   | `release.yml`: `candidate.txt` + `image-digest.txt` (docker build + inspect) + `sbom.json` + `container-scan-report.txt` + `coverage/coverage-summary.json` + `.do-harness/` release-set receipts, retention 90d |
| EV-04 | Uploads are visible signals, not silent absences                   | done   | `if: always()` on every evidence step (a red run leaves red receipts); `if-no-files-found: warn` surfaces an empty upload in the job log; skip/fail status is step-visible                                       |
| EV-05 | `feature_request.md` issue template                                | done   | `.github/ISSUE_TEMPLATE/feature_request.md`: use case, token-budget impact, plugin-vs-kernel routing to the plan/ADR pipeline                                                                                    |

Coverage drop-delta check (optional AC) is deferred: the summaries uploaded by
EV-02 are the stored series; a delta-failing check needs a recorded baseline
decision that belongs with the owner's coverage policy — noted as open risk
rather than improvised.

## Evidence

- Files: `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `vitest.config.ts`, `.github/ISSUE_TEMPLATE/feature_request.md`, `docs/release.md`, this plan, `plans/README.md`.
- Commands: `npx tsx scripts/ci-contract.ts` → PASS; `npx vitest run scripts/test/ci-contract.test.ts` → PASS (added steps do not violate parity: no forbidden re-spelled stages; `npm run signals --` is a new allowed run line).
- Risks/open questions: the receipt step re-runs the sensor suite in the check job (doubles compute — the issue explicitly recommends it); CI cost is the owner's trade-off to revisit. Coverage drop-delta check deferred (above). PR #238 review finding: upload-artifact excludes hidden files by default, so the `.do-harness/` uploads need `include-hidden-files: true` — fixed in this commit and verified by the next run's artifact contents.
- Status: done (EV-02/03 verified by CI on this PR; local run impossible for upload steps).
