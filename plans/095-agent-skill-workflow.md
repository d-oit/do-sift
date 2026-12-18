# Plan 095 — Mandatory skill and upstream harness workflow

Status: done (2026-12-13; AGD-01; verification blockers cleared in plan 096). Owner: maintainer.

## Context

The existing coding workflow says to read "any skill covering the work" but does
not require an explicit skill-selection step for every request. Its upstream
CLI examples also name v0.8.0, while the official GitHub release endpoint and
installed binary both report v0.11.0 as current on 2026-12-13.

## Scope and decisions

- Require agents to identify and read applicable skills before acting; use
  `do-harness skills suggest` to discover candidates, and do not force an
  unrelated skill when no match exists.
- Keep do-sift's first-party `npm run signals` as the enforced hook/CI runner.
  Use upstream `do-harness` for task registration and scoped evidence when
  available; do not overwrite first-party receipts with upstream artifacts.
- Keep installation guidance rolling: check the official latest release first,
  then verify exact release checksum and GitHub attestation for prebuilt
  binaries. Do not reinstall an already current, provenance-verified tool.
- No product code, sensor configuration, policy, workflow, or task method changes.

## Tasks

| ID     | Task                                                                    | Method / gate                                                         | Status |
| ------ | ----------------------------------------------------------------------- | --------------------------------------------------------------------- | ------ |
| AGD-01 | Make skill selection mandatory and refresh do-harness version guidance. | `vertical-event-slice`; `skills`, `links`, `feedback`, `verification` | done   |

## Ordered subtasks

1. Verify the official current release and CLI skill/task commands; inspect the
   existing repo-specific skills and workflow rules.
2. Update AGENTS.md to require matching-skill discovery and reading, preserve
   the first-party/upstream runner boundary, and record the current verified
   release without creating a permanent version pin.
3. Run focused skills/link checks and feedback/verification; record evidence.

## Acceptance

- Every task begins by identifying and reading applicable skills; the workflow
  uses `do-harness skills suggest` and explicitly avoids unrelated skills.
- `AGENTS.md` correctly states the current installed upstream CLI version and
  the procedure to check and verify future releases; it retains the distinction
  between upstream task receipts and first-party enforced sensor receipts.
- The plan records source URLs, commands and results. No install or repository
  files are changed outside this documentation slice.

## Evidence

### AGD-01 evidence

Files: `AGENTS.md`, `plans/095-agent-skill-workflow.md`, `plans/README.md`.

Commands:

- `do-harness version` → `do-harness 0.11.0 (c672d1a 2026-12-11)`.
- `gh api repos/d-o-hub/do-harness/releases/latest --jq '{tag_name, html_url, published_at}'`
  → `v0.11.0`, official GitHub release published 2026-12-11.
- `do-harness skills suggest --query "Update AGENTS.md so agents always load matching skills and use do-harness task/evidence workflow" --limit 5`
  → selected `dev-signals`; read its skill.
- `do-harness task add "AGD-01 mandatory skills and current harness guidance" --method vertical-event-slice`
  → added upstream task 14.
- `do-harness verify --record --set feedback --only skills --only links --task 14 --evidence /tmp/do-harness-AGD-01.json --strict`
  → skills PASS; links PASS.
- `npm run signals -- verify --set feedback --only links` → PASS.
- `npm run signals -- verify --set feedback --only skills` → PASS.
- `npm run signals -- verify --set feedback --only skills --only links`
  → exit 2; first-party CLI accepts one `--only` option per invocation.
- `npx prettier --check AGENTS.md plans/095-agent-skill-workflow.md plans/README.md`
  → pass.
  Initial blockers (format strike and negative `durationMs`) were reproduced and
  resolved by DUR-01 in Plan 096. After the fixes:

- `npm run signals -- verify --set feedback` → green; all 11 feedback sensors passed.
- `npm run signals -- verify --set verification` → green; all 13 verification sensors passed, including tests, evals, and build.
- `do-harness verify --record --set feedback --task 14 --output /tmp/do-harness-AGD-01-feedback-final.json --strict`
  → all feedback sensors passed.
- `do-harness verify --record --set verification --task 14 --output /tmp/do-harness-AGD-01-verification-final.json --strict`
  → all verification sensors passed.
- `do-harness task done 14` → AGD-01 task complete.

Official sources: [v0.11.0 release](https://github.com/d-o-hub/do-harness/releases/tag/v0.11.0),
[v0.11.0 CLI reference](https://github.com/d-o-hub/do-harness/blob/v0.11.0/docs/cli.md),
[upstream agent workflow](https://raw.githubusercontent.com/d-o-hub/do-harness/main/AGENTS.md).

Risks/open questions: installed do-harness matches the official latest release;
the CLI warns that its release binary was built before the current workspace
revision. `npm run signals` remains the enforced first-party sensor runner.
Status: done.
