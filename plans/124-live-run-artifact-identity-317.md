# Plan 124 — Distinct live-run artifact identity per invocation (#317)

Status: done (2026-12-23; LRA-01, issue #317). Owner: agent.

## Context

`scripts/eval-live.ts` derived its run ID from provider, model ID, and the UTC
date only (`live-run-<provider>-<model>-YYYY-MM-DD`). Two completed runs of the
same model on the same day therefore shared one destination, and
`writeFileSync` truncated it without exclusive creation. A failing gate run
followed by a passing one left only the pass on disk, while
`scripts/release-check.ts` (and the server activation gate in
`apps/server/src/config.ts`) scan `evals/quality/live-run-*.json` for
failures — so a same-day retry could silently erase a failed gate. A model slug
containing `/` could also create a nested path outside that flat scan.

## Tasks

| ID     | Task                                                                                                                           | Status |
| ------ | ------------------------------------------------------------------------------------------------------------------------------ | ------ |
| LRA-01 | Unique filesystem-safe run ID per invocation, exclusive creation, documented overwrite and archive semantics, regression tests | done   |

## Acceptance

- One unique, filesystem-safe run ID per invocation keeps the `live-run-`
  prefix and `.json` suffix, a sortable UTC timestamp, and a
  collision-resistant suffix; the raw provider and model values stay in
  `providerMetadata`.
- Generated filenames are created exclusively; a collision is retried with a
  new suffix and never truncates an existing artifact. The artifact, its path,
  and the CLI output all carry the same ID.
- Documented explicit `--output` behavior is preserved (that exact path, and it
  still overwrites), and the overwrite semantics are documented.
- Maintainer acknowledgement/archival of a superseded failure is documented and
  keeps the evidence; `release-check` stays strict for unresolved failures.
- Refusal and secret-redaction behavior unchanged.

## Evidence

### LRA-01 evidence — 2026-12-23

Files: `scripts/live-run-artifacts.ts` (new), `scripts/eval-live.ts`,
`scripts/test/eval-live-run-identity.test.ts` (new),
`scripts/test/release-check.test.ts`, `docs/live-eval-runbook.md`,
`plans/README.md`, `plans/124-live-run-artifact-identity-317.md`,
`docs/plan-status.md`, `CHANGELOG.md`.

Commands:

- Red: `npx vitest run scripts/test/eval-live-run-identity.test.ts scripts/test/release-check.test.ts`
  → FAIL (`Cannot find module '../live-run-artifacts.js'`; the runner still
  derived one date-based ID and truncated the shared destination).
- Green: `npx vitest run scripts/test/eval-live-run-identity.test.ts
scripts/test/eval-live-fail-fast.test.ts scripts/test/eval-live-observations.test.ts
scripts/test/release-check.test.ts` → PASS (25 tests). The frozen-clock test
  writes a failing run and a passing retry of `openai-compat/test-model` into
  one directory and reads both files back; the release-check tests place a
  `passed: false` artifact built from the new `live-run-*` naming in a fixture
  repository and assert the check fails, then archive it and assert the check
  passes with the bytes still on disk.
- `npm run check:fast` → PASS 11/11 (prettier, eslint, typecheck, policy,
  staged-ts-size, tenant-scope, guardrails, skills, governance, links, deps).
- `npm run build` → PASS (`tsc -b tsconfig.build.json`).
- `node node_modules/tsx/dist/cli.mjs scripts/eval.ts` → PASS (46 deterministic
  cases, 0 external network calls, 0 paid model calls).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npx vitest run` → PASS (129 files / 1344 tests;
  the two real-Chromium tests were skipped locally because this VM lacks the
  browser system libraries — CI runs them).
- `npx vitest run -c vitest.unit.config.ts` → PASS (16 files / 127 tests).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npx vitest run --coverage` → PASS (lines
  88.25%, floor 85%).
- `npm run plan:status` → wrote `docs/plan-status.md` (121 plans).
- PR #318 Codacy follow-up (2026-12-23): Codacy reported 3 new
  `security/detect-non-literal-fs-filename` findings in
  `scripts/live-run-artifacts.ts` (both `writeFileSync` calls and `mkdirSync`).
  Added narrow line-scoped suppressions with a bounded-path rationale (ADR 0014) and enabled the rule locally for the new file in `eslint.config.mjs`.
- `npx eslint scripts/live-run-artifacts.ts scripts/eval-live.ts` → PASS;
  `npm run check:fast` → PASS.

Risks/open questions:

- Archiving a superseded failure is a documented `git mv` procedure, not an
  automated command; the strict flat scan is deliberately unchanged, so a
  maintainer who archives must record the date and reason (runbook section 2).
- `--output` keeps its documented overwrite of an exact path by design; only
  generated filenames are exclusive, which the runbook now states explicitly.
