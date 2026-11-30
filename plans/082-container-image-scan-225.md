# Plan 082 — Container image vulnerability scan (issue #225)

| ID     | Task                                                               | Status | Evidence                                                                                                                                                                                                           |
| ------ | ------------------------------------------------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SCAN-1 | Add the scheduled + on-demand image scan workflow                  | done   | `.github/workflows/container-scan.yml`: builds the runtime image, runs trivy-action, fails on fixable HIGH/CRITICAL, uploads `container-scan-report.txt` (`if: always()`)                                          |
| SCAN-2 | Exception policy with expiry, consistent with the npm triage model | done   | `policies/container-exceptions.trivyignore` — one CVE per line with a mandatory `exp:YYYY-MM-DD`; trivy stops honoring an entry after expiry (expired entries are enforced by the scanner, not by reviewer memory) |
| SCAN-3 | Pin the scan action by full commit SHA with a version comment      | done   | `aquasecurity/trivy-action@a9c7b0f06e461e9d4b4d1711f154ee024b8d7ab8` # v0.36.0 (tag commit resolved via API; March 2026 trivy-action incident CVE-2026-33634 makes SHA pinning non-negotiable)                     |
| SCAN-4 | Wire the scan into the release signal set                          | done   | `release.yml` scans the candidate image with the same gate and includes `container-scan-report.txt` in the `release-candidate-<version>` evidence bundle; `docs/supply-chain.md` updated                           |

Sources (checked 2026-11-30): [aquasecurity/trivy-action](https://github.com/aquasecurity/trivy-action) v0.36.0 (trivyignores, ignore-unfixed, severity, exit-code inputs verified against the tag's action.yaml).

## Evidence

- Files: `.github/workflows/container-scan.yml`, `.github/workflows/release.yml`, `policies/container-exceptions.trivyignore`, `docs/supply-chain.md`, this plan, `plans/README.md`.
- Commands: workflow YAML reviewed locally; the scan itself runs in CI (this PR's runs exercise `release.yml` inputs only on dispatch). Trivy inputs verified against the pinned tag's `action.yaml`.
- Risks: a red weekly scan is the designed visibility (fixable HIGH/CRITICAL in base images); the empty exceptions file means the gate starts strict. SARIF upload to code scanning intentionally deferred (optional per issue; artifact is the record).
- Status: done.
