# Plan 111 — Plans compaction, cleanup, and skill distillation

Status: done (2026-12-18; PLC-01…PLC-04). Owner: agent.

Trigger: owner request (2026-12-18): "use all learning, update-compact plans/
folder . cleanup, distill skills".

## Context

The `plans/` folder reached 110 numbered files. `plans/README.md` had grown a
second hand-maintained index that duplicated `docs/plan-status.md`. Three plan
numbers were duplicated by concurrent branches (089, 090, 107), risk R-21 still
described a Node 24 type/runtime floor that plan 104 had already raised to 26,
and recent slices surfaced recurring lessons that were not yet in the
feedforward guides.

Lessons used (plans 102–110, reviews, and this session):

- Adding a tenant-data export/route/tool/command without classifying it in
  `scripts/tenant-scope-manifest.ts` fails `tenant-scope` (plan 102
  `CollectionsRepository.page`; plan 107 `RRF_K`).
- Codacy/ErrorProne findings recurred: redundant `??` on narrowed values,
  dynamic object indexing and env-key lookups, and local `const` arrow helpers
  flagged by lexical-scope rules (plans 089 PEF-04, 105, 107 retrieval, 114).
- Checks must run on the supported Node runtime (Node 26 floor, plan 104); a
  headless VM without browser system libraries needs
  `DO_SIFT_ALLOW_BROWSER_SKIP=1`, which skips only the two real-Chromium tests
  locally and must not enter CI or config (plans 105, 108, 109, 110).
- Plan status edits require `npm run plan:status`; the `tests` sensor fails on
  a stale `docs/plan-status.md` (plans 091, 102, 103).
- User-facing merges need a `CHANGELOG.md` bullet under `[0.1.0] — UNRELEASED`
  (plan 110 closed seven missing entries).
- Skill frontmatter is parsed as simple top-level `key: value` scalars; an
  empty description can no longer consume a sibling field, and multiline/flow
  YAML is not supported (plan 114, issue #293).
- Release verification runs are serialized per repository and tag; the newest
  pending or failure status supersedes an older success (plan 106).
- The TS 7 spike proved that a newer compiler binary is not a drop-in package
  when the package API is imported (plan 104; already distilled in
  `spike-runner`).

## Scope and decisions

- Docs and guides only: no code, workflow, policy, invariants, or dependency
  edits.
- Compact navigation instead of rewriting history (plan 015 guardrail): keep
  every plan file, task ID, and evidence block; the README queue lists open
  work, recent closeouts, and a renumbering note, and links the generated
  index.
- Renumber only duplicate plan files; keep the number cited by docs, skills,
  or the changelog, and update every in-repo reference. Task IDs stay stable.
- Distill only patterns with two or more occurrences or non-trivial recovery,
  per `skill-distiller`; extend existing guides before adding new ones.
- Close R-21 with the plan 104 TYPES-02 evidence (ADR 0016) and normalize
  recent status lines so the generated index reads `done` consistently.

## Tasks

| ID     | Task                                                                                                                                                       | Method / gate                                      | Status |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------ |
| PLC-01 | Compact `plans/README.md` queue to open work, recent closeouts, and a link to the generated index; add the unique-number rule.                             | `vertical-event-slice`; `skills`, `links`          | done   |
| PLC-02 | Renumber duplicate plan files (089→112, 090→113, 107→114), update references, close R-21, normalize recent status lines, regenerate `docs/plan-status.md`. | `vertical-event-slice`; `tests`                    | done   |
| PLC-03 | Distill recurring lessons into `AGENTS.md` and the owning skills.                                                                                          | `vertical-event-slice`; `skills`                   | done   |
| PLC-04 | Run the gates and record evidence; commit and update the PR.                                                                                               | `vertical-event-slice`; `feedback`, `verification` | done   |

## Acceptance

- `plans/README.md` no longer duplicates the full plan list; open items and
  recent closeouts are reachable, and `docs/plan-status.md` is linked.
- Plan filenames have unique numbers; renamed files and all in-repo references
  agree; task IDs are unchanged.
- R-21 reads closed with the plan 104 TYPES-02 / ADR 0016 evidence.
- Recent plan statuses parse to `done`; `npm run plan:status -- --check`
  passes.
- `AGENTS.md`, `implement-slice`, `dev-signals`, `prepare-release`, and
  `skill-distiller` carry the distilled rules; `skills` and `links` pass.
- No file outside documentation/guides/plan records changes.

## Evidence

### PLC-01…PLC-04 evidence (2026-12-18)

Files changed: `plans/README.md`,
`plans/112-policy-enforcement-254.md`, `plans/113-sensor-implementations.md`,
`plans/114-skills-frontmatter-description-293.md` (renames from 089/090/107),
`plans/111-plans-cleanup-skill-distillation.md`, `CHANGELOG.md` (plan 114
reference), `plans/risks.md` (R-21 closed), status-line normalizations in
plans 042, 043, 044, 053, 055, 087, 094–110, reference updates in plans 094 and
096, `AGENTS.md`, `.agents/skills/implement-slice/SKILL.md`,
`.agents/skills/dev-signals/SKILL.md`,
`.agents/skills/prepare-release/SKILL.md`,
`.agents/skills/skill-distiller/SKILL.md`, `docs/plan-status.md` (generated).

Checks (Node v26.15.0, official tarball; `DO_SIFT_ALLOW_BROWSER_SKIP=1` for
the two real-Chromium tests locally):

- `npx prettier --write` on the touched Markdown → exit 0.
- `npm run plan:status` → `plan-status: wrote docs/plan-status.md (111 plans)`;
  `npm run plan:status -- --check` → PASS.
- `npx vitest run scripts/test/plan-status.test.ts scripts/test/skills-check.test.ts`
  → 2 files, 23 tests passed.
- `npm run check:fast` → PASS 11/11 (prettier, eslint, typecheck, policy,
  staged-ts-size, tenant-scope, guardrails, skills, governance, links, deps).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run check` → exit 0, 14/14 PASS
  (prettier, eslint, typecheck, policy, staged-ts-size, tenant-scope,
  guardrails, skills, governance, links, deps, tests, evals, build).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set feedback` →
  green (11 sensors).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set verification` →
  green (14 sensors).

## Risks / open questions

- Plan file renames change URLs for `112`, `113`, and `114`; in-repo references
  are updated, but external links in old PR or issue comments still use the
  old filenames.
- Historical evidence text inside plans 094 and 096 names the old plan-089
  filename only in its original narrative; paths were updated where they
  point to a file, while task IDs remain unchanged.
