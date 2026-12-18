# Plan 106 — Serialize verification receipts for one release tag (#290)

Status: done (2026-12-16; RVR-01, issue #290). Owner: agent.

## Context

`.github/workflows/verify-release.yml` included `github.run_id` in its
concurrency group. Two dispatches for one release tag could run at the same
time, write pending and terminal statuses to `release/verified/<tag>`, and a
slower earlier run could supersede a later result. `scripts/release-identity.ts`
reads the newest matching status, so the final receipt could disagree with the
most recent verification attempt.

## Tasks

| ID     | Task                                                                                                                  | Status |
| ------ | --------------------------------------------------------------------------------------------------------------------- | ------ |
| RVR-01 | Group verification by repository and release tag with active runs uncancelled; cover retry receipts; document retries | done   |

## Implementation notes

- `verify-release.yml` concurrency group is now
  `verify-release-${{ github.repository }}-${{ github.event.client_payload.tag }}`
  with `cancel-in-progress: false`. Identity validation stays before the
  pending status write; the status context and newest-status-wins rule are
  unchanged.
- `plans/RELEASING.md` documents the serialization and retry behavior: a retry
  waits for an active run, the newest pending dispatch owns the final verdict,
  and a newer pending or failure status supersedes an older success.

## Evidence

Files changed: `.github/workflows/verify-release.yml`,
`scripts/test/release-workflow.test.ts`, `scripts/test/release-identity.test.ts`,
`plans/RELEASING.md`, `plans/106-release-verification-retry-290.md`,
`plans/README.md`, `docs/plan-status.md`.

- Red: `npx vitest run scripts/test/release-workflow.test.ts
scripts/test/release-identity.test.ts` → 1 failed (concurrency group lacked
  the tag and still used `github.run_id`), 23 passed.
- Green: same focused tests → 24 passed (6 workflow, 18 receipt tests);
  `npm run plan:status -- --check` → PASS; `npm run check:fast` → 11/11
  PASS.
- No live release was created; tests use fake GitHub facts and workflow text.

## Risks / open questions

- The GitHub Actions concurrency group is not executed locally; the workflow
  test evaluates its expression text, and real serialization behavior is
  confirmed only by GitHub on dispatch. The change touches `.github/workflows`,
  which is an approval-boundary path; it lands only through a reviewed PR.
