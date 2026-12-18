# Plan 113 — Implement lockfile-installed mismatch and CUDA-skip verification sensors (issue #251)

Status: done (2026-12-05, PR #256 merged as 5f8bcfb). Owner: agent. Renumbered from plan 090 on 2026-12-18 so it no longer shares a number with `090-release-control-plane.md`; task IDs are unchanged.

## Context

Issue #251 identified two gaps in the dev‑signal harness:

1. **Lockfile‑installed mismatch**: Developers running `npm install` instead of `npm ci` can drift from the lockfile, causing CI‑local discrepancies.
2. **CUDA‑skip verification**: The `tar` vulnerability path activates when CUDA downloads run. The mitigation (`ONNXRUNTIME_NODE_INSTALL_CUDA=skip`) must be verified across all environments.

The `dependency‑freshness` skill and `dev‑signals` skill guided the implementation.

## Tasks

| ID     | Task                                                                                                                                    | Status |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| SEN-01 | Extend `scripts/deps‑check.ts` with `checkInstalledVersions()` that compares installed `node_modules` versions against lockfile entries | done   |
| SEN-02 | Add advisory warnings to the `deps` sensor output for any mismatched packages (does not fail the gate)                                  | done   |
| SEN-03 | Add CUDA‑skip verification: warn if neither env var nor deprecated `.npmrc` config is present                                           | done   |
| SEN-04 | Update `scripts/test/deps‑check.test.ts` with unit tests for the new functions                                                          | done   |
| SEN-05 | Run verification (`npm run check:fast`, `npm run verify`) to confirm no regression                                                      | done   |

## Implementation

### SEN‑01/02: Lockfile‑installed mismatch sensor

Added `checkInstalledVersions()` to `scripts/deps‑check.ts`:

- Pure over two lock objects: the committed `package-lock.json` and npm's
  hidden lockfile `node_modules/.package-lock.json` (the actually-installed
  tree).
- Compares top-level entries only — `node_modules/name` and
  `node_modules/@scope/name` (one regex, no index math); nested copies are
  the parent's business, and entries absent from a pruned install are skipped.
- Outputs warnings for mismatches (e.g., `vitest: installed 5.1.0 but
lockfile has 5.1.1`); advisory only — does not fail the gate.
- The CLI reads the hidden lockfile through its fixed repo-relative literal
  path. First draft read every package's `package.json` with a `join()`-built
  path and was flagged by Codacy (`security/detect-non-literal-fs-filename`
  ×3, `security/detect-object-injection`, `no-unnecessary-condition`,
  `no-unnecessary-optional-chain`). Restructuring to the hidden lockfile
  removed the dynamic filesystem access instead of suppressing the rules.

### SEN‑03: CUDA‑skip verification

Added checks to `deps` sensor main function:

- Checks `process.env.ONNXRUNTIME_NODE_INSTALL_CUDA === "skip"`
- Checks `.npmrc` for deprecated `onnxruntime‑node‑install‑cuda=skip` line
- Warns if neither is present (tar vulnerability path may be active on Linux)
- Notes when env var is set ("good") or deprecated config exists

### SEN‑04: Tests

Extended `scripts/test/deps‑check.test.ts`:

- Tests `checkInstalledVersions` with missing node_modules
- Tests scoped‑package handling
- All 16 tests pass

### SEN‑05: Verification

- `npx vitest run scripts/test/deps-check.test.ts` — PASS, 16/16.
- `npm run check:fast` — PASS 9/9 (deps sensor included).
- `npm run verify` — PASS (check + test:coverage), run after the sensor change; 124 package tests green.
- `npx tsx scripts/deps-check.ts` with `ONNXRUNTIME_NODE_INSTALL_CUDA=skip` prints both notes and `PASS`; without either signal it prints the WARN line (verified by reading the branch, not by unsetting the env in CI).

## Output examples

```
deps: NOTE — .npmrc contains deprecated onnxruntime-node-install-cuda=skip config
deps: NOTE — ONNXRUNTIME_NODE_INSTALL_CUDA=skip is set (good)
deps: WARN — 2 package(s) differ from lockfile (run npm ci):
  vitest: installed 5.1.0 but lockfile has 5.1.1
  @duckdb/node-api: installed 1.4.1-r.5 but lockfile has 2.0.0-r.1
deps: PASS (322 resolved packages, …)
```

## Impact

- **Proactive drift detection**: catches CI‑local discrepancies before they cause confusion
- **Security awareness**: ensures tar vulnerability remains mitigated
- **Developer experience**: gentle warnings, not blocking failures
- **Skill alignment**: follows `dev‑signals` and `dependency‑freshness` patterns

## Related

- Issue #251: "[GUARDRAILS] Add sensors for lockfile-installed mismatch and CUDA-skip verification"
- Plan 089: tar vulnerability mitigation (dependency exception, CI/Docker hardening)
- `dev‑signals` skill: sensor implementation guidance
- `dependency‑freshness` skill: dependency triage patterns
