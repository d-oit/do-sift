# Plan 110 — CHANGELOG closeout for plans 102–109

Status: done (2026-12-18; CHG-01). Owner: agent.

## Context

Plans 094 and 097–101 each added a `CHANGELOG.md` bullet under
`[0.1.0] — UNRELEASED`. Merged plans 102–109 did not. The unreleased 0.1.0
changelog is therefore missing collections paging (#270), docs discoverability
(#255), the Node 26 floor and TypeScript 7 compiler alias (#250), `eval:live`
fail-fast (#221), release verification retry (#290), the per-query retrieval
regression gate and hit-mapping fixes (#287, #292, #297, #298), and the skill
description validation fix (#293).

## Scope and decisions

- Docs only: `CHANGELOG.md` gains one bullet per merged change, placed at the
  top of the `### Added` section, following the existing title + issue + plan
  style. No code, workflow, policy, or invariant edits.
- Record the closeout as plan 110 so the task has an ID and evidence, and add
  it to the `plans/README.md` queue and the generated `docs/plan-status.md`.
- Do not rewrite existing bullets or reorder older entries.

## Tasks

| ID     | Task                                                                                | Method / gate                   | Status |
| ------ | ----------------------------------------------------------------------------------- | ------------------------------- | ------ |
| CHG-01 | Add missing `CHANGELOG.md` entries for merged plans 102–109; run checks; open a PR. | `vertical-event-slice`; `tests` | done   |

## Acceptance

- `CHANGELOG.md` under `[0.1.0] — UNRELEASED` has entries for collections
  paging, docs discoverability, Node 26 floor and TS 7 alias, `eval:live`
  fail-fast, release verification retry, retrieval regression gate and
  hit-mapping fixes, and the skill description fix.
- Each entry cites its issue/PR and plan numbers and matches the existing
  style.
- `npm run plan:status -- --check`, `npm run check:fast`, full `npm run check`,
  and the dev-signal feedback and verification sets pass.
- No file outside `CHANGELOG.md`, the plan records, and the generated plan
  index changes.

## Evidence

Files changed: `CHANGELOG.md`,
`plans/110-changelog-closeout-102-109.md`, `plans/README.md`,
`docs/plan-status.md`.

- `npx prettier --write CHANGELOG.md
plans/110-changelog-closeout-102-109.md plans/README.md` → exit 0.
- `npm run plan:status` → wrote `docs/plan-status.md` (110 plans);
  `npm run plan:status -- --check` → PASS.
- `npm run check:fast` → PASS 11/11.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run check` → exit 0, 14/14 PASS
  (prettier, eslint, typecheck, policy, staged-ts-size, tenant-scope,
  guardrails, skills, governance, links, deps, tests, evals, build).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set feedback` →
  green.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set verification` →
  green.
- Ran under Node v26.15.0 (official tarball; the VM default is v24.22.1).

## Risks / open questions

- The two real-Chromium tests skip locally under
  `DO_SIFT_ALLOW_BROWSER_SKIP=1` because the VM lacks the browser system
  libraries; CI runs them.
- Docs only: no code, workflow, policy, or invariant change. The PR is opened
  for review; merging is not performed here.
