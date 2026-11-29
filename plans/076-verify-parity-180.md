# Plan 076 — CI runs the canonical verify commands (#180 slice 2)

Status: done (2026-11-29, PR #218). Owner: maintainer.

Plan 056 (PR #193) documented `verify:fast` / `verify` as the canonical
gates and deliberately left CI invocation untouched: the `check` job still
spelled out `npm run build`, `npm run check`, `npm run evals:dashboard`,
`npm run test:coverage` as separate steps. Those were the same underlying
scripts, but "CI and local execution use the same command" (issue #180
acceptance criterion) held by convention only — nothing stopped the two
surfaces from drifting. This slice makes CI invoke the canonical entry
points directly.

## Task IDs

| ID    | Task                                                                                                                                                           | Status |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| VP-01 | ci.yml `check` job runs `npm run verify` + `npm run evals:dashboard` instead of re-spelling build/check/test:coverage                                          | done   |
| VP-02 | `check-windows` keeps its explicit build step and runs `npm run verify:fast`; `check-macos` runs `npm run verify:fast`                                         | done   |
| VP-03 | ci-contract regression test (`scripts/test/ci-contract.test.ts`): pure parser + invariants pinning the canonical commands and the #182 aggregate-gate contract | done   |

## Decision notes

- `npm run verify` = `check` (which already includes build) +
  `test:coverage`. CI's old step list ran the build twice (standalone step,
  then again inside `check`); one canonical invocation removes that double
  build with no semantic change to what is verified.
- `evals:dashboard` stays a separate CI-only step (it regenerates a tracked
  artifact from the eval outputs `verify` just produced) — exactly as
  `docs/contributing-guide.md` already documents it.
- The parity test is line-based by necessity (the repo has no YAML
  dependency and adding one for a ~250-line static file is not justified).
  It parses only the shapes `ci.yml` actually uses (2-space job keys,
  list-style `needs`, `- run:` steps) and fails closed on unexpected
  shapes, so a restructuring shows up as a test failure, not as a silent
  pass. Documented limit: YAML anchors/aliases are not supported.
- The same test file pins the #182 aggregate-gate contract (RC-01/RC-02 in
  plan 077) so the two issues share one parser instead of growing two.

## Evidence

- `npx vitest run scripts/test/ci-contract.test.ts` — red before the ci.yml
  edit (check job asserted to run `npm run verify`; gate absent), 12/12
  green after.
- `npm run check:fast` — PASS (9/9 steps, ~24s wall on the dev container).
- `npm run signals -- verify --set feedback` — verdict green
  (`.do-harness/evidence.feedback.json`, 9 sensors, ~19.6s).
- `do-harness verify --record --set verification --task 1` — 12/12 sensors
  PASS, exit 0 (task-scoped receipt in `.do-harness/agent_state.db`).
- Local gate durations (documented for #180): fast gate ~20–25s; full
  `verify` (tests + evals + build + coverage) ~5 min on the dev container.
  CI durations recorded from the PR run in the issue thread at merge time.
