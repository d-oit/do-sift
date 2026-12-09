# Plan 092 — Local ESLint security rule parity (PR #263 follow-up)

Status: done (2026-12-08; PR #263 merged as a4c4a9e). Owner: maintainer.
Upstream task: 9 (`vertical-event-slice`).

## Context

Codacy reports `security/detect-non-literal-fs-filename` findings on intentional dynamic filesystem paths in release verification and repository policy scanners. The root ESLint configuration does not register `eslint-plugin-security`; named inline suppressions therefore fail local ESLint as unknown rules. Bare suppressions are too broad because they disable every rule on the affected line. ADR 0014 records the approved local lint integration.

The policy scanner's directory walker currently follows filesystem symlinks. Narrow filesystem-rule suppressions are only justified after that walker is bounded to actual repository directories and files.

## Tasks

| ID      | Task                                                                                                                                                                                                                                                                                                                                                                                                 | Method / gate                                                         | Status |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------ |
| LINT-01 | Align local ESLint with Codacy for non-literal filesystem paths in `scripts/release-assets.ts` and `scripts/policy.ts`: add and register `eslint-plugin-security`, enable only that rule in those files, retain only justified named suppressions, and make the policy walker skip symlink entries. Add a failing symlink-escape fixture and verify the enforcer does not scan outside the checkout. | `vertical-event-slice`; `tests`, `policy`, `feedback`, `verification` | done   |

## Ordered subtasks

1. Add a failing symlink-escape fixture to the policy enforcer probe.
2. Change the walker to skip symlink entries and restrict scans to actual repository directories/files.
3. Add and register `eslint-plugin-security`, enable only the filesystem-path rule, and retain justified named suppressions.
4. Run focused tests and configured policy/feedback/verification sensors; record task-scoped evidence.

## Acceptance

- `scripts/release-assets.ts` and `scripts/policy.ts` have local coverage for the exact Codacy rule; unannotated dynamic filesystem paths in those files fail lint.
- No unqualified or global suppression disables the filesystem-path rule or other lint rules.
- Release asset paths are restricted to the version-derived allowlist; policy scans traverse only actual files/directories under the repository root and skip symlinks.
- A test demonstrates that a symlink to an external fixture cannot make the policy scanner inspect files outside its root.
- `npm run check:fast`, the focused policy tests, and first-party feedback/verification signals pass; task-scoped upstream evidence is recorded.

## Scope and risks

The lint rule is scoped to the release asset verifier and policy scanner where this task’s Codacy findings occurred; enabling it repo-wide surfaced unrelated existing dynamic filesystem uses outside this slice. No runtime dependency, workflow, or policy invariant is widened. The policy walker is intentionally hardened to skip symlinks and scan only files/directories within the repository root. Confirm the selected plugin version supports the repository’s ESLint 10.

## Evidence

### LINT-01 evidence — 2026-12-08

Files: `eslint.config.mjs`, `package.json`, `package-lock.json`,
`scripts/policy.ts`, `scripts/release-assets.ts`,
`scripts/test/invariant-enforcement.test.ts`, `plans/adr/0014-eslint-security-rule-parity.md`.
Commands: `npx vitest run scripts/test/invariant-enforcement.test.ts scripts/test/release-assets.test.ts` → PASS (14 tests); `npx eslint scripts/policy.ts scripts/release-assets.ts` → PASS; `npm run policy` → PASS (6 checks, 0 findings); unannotated `readFileSync(process.argv[1]!, "utf8")` via `npx eslint --stdin --stdin-filename scripts/release-assets.ts` → expected exit 1 for `security/detect-non-literal-fs-filename`; `npm run check:fast` → PASS (10/10); `npm run verify` → PASS; `npm run signals -- verify --set feedback`, `--set verification`, and `--set release` → PASS; task-scoped do-harness `tests` (twice), `evals`, `skills`, and final `verification` for task 9 → PASS; `do-harness task done 9` → done.
Risks/open questions: none for this slice. PR #263 merged as a4c4a9e; Codacy, CodeQL, and all required CI checks passed.
Status: done (2026-12-08; PR #263 merged as a4c4a9e).
