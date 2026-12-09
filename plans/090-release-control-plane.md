# Plan 090 — Release control-plane parity (upstream do-harness)

Status: done (2026-12-08; PR #263 merged as a4c4a9e). Owner: maintainer.

## Context

Plan 087 added the Node-adapted release manager, candidate workflow, and
release runbook. The current automation does not enforce the upstream
successful-main-run boundary: `auto-release.yml` starts on `push`, derives
through `|| true`, reconciles only an eligible PR, and has no current-main
identity check or candidate dispatch. The runbook says merge tags a release,
but the workflow does not implement that step. `release.yml` interpolates
workflow inputs into shell source; its candidate path then executed code
checked out at a resolved SHA in a privileged workflow. Recovery now relies
on the trusted immutable-release receipt and skips historical tag execution.

This task implements the selected control-plane and candidate-preparation
scope. Workflow artifacts remain private run evidence. No workflow creates,
moves, or pushes tags; creates or uploads to a GitHub Release; publishes to
npm/GHCR; or deploys. Those actions remain maintainer-approved under
`AGENTS.md`.

## Tasks

| ID     | Task                                                                                                                                                                                                                                                               | Method / gate                                                                                   | Status |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ------ |
| REL-01 | Gate release preparation on the exact successful `ci.yml` run for current `main`; reconcile only automation-owned release PRs; fail closed on unverifiable tag/release identity or completion receipts; produce idempotent candidate evidence without publication. | `vertical-event-slice`; `tests` → `evals` → `skills`; final `release`, `policy`, `verification` | done   |

### Ordered subtasks

1. Define the event, identity, and receipt contracts; add failing behavior tests for green-main, stale SHA, absent/unreadable facts, duplicate candidate, and recovery mismatch. (`tests`)
2. Implement the testable identity resolver and `release-manager.sh --published` gate. A tagged basis without a verified completion receipt resolves to `pending-release`; API errors never become an empty receipt list. (`tests`)
3. Trigger automation only after successful `ci.yml` completion for a `main` push (or explicit manual preparation that independently proves the same gate). Reconcile bot-owned `release/vX.Y.Z` PRs, dispatch one candidate for an exact current SHA, validate recovery against immutable release identity, add a separate trusted default-branch published verifier that records completion only after asset checksums pass, and keep public publish/tag actions absent. (`evals`)
4. Correct the release runbooks to the implemented lifecycle; perform the release-workflow security review and record findings. (`skills`)

## Acceptance

- A release action requires a successful `ci.yml` push run for the exact SHA that is still `origin/main`. Manual `force` may bypass only the batch threshold, never this gate.
- Missing or unreadable GitHub/ref/status data fails closed. Candidate and recovery inputs are validated as data, not interpolated into shell source.
- An untagged workspace version remains `pending`; a tagged basis lacking a verified completion receipt is `pending-release` and cannot produce another release PR or candidate.
- Reconciliation may update or close only release PRs owned by `github-actions[bot]`, based on `main`, in the reserved release branch namespace. It must not overwrite or delete unrelated branches.
- Candidate mode requires its validated SHA to equal the dispatch commit and checks out `github.sha` before `npm ci`; it runs the configured release checks and uploads only a private Actions evidence artifact. Recovery validates tag → commit, immutable GitHub Release identity/assets, and `release/verified/<tag>` receipt, then skips historical payload execution; it never moves or recreates a tag or Release.
- A separate `repository_dispatch` verifier runs trusted default-branch code, resolves the remote tag, verifies the tagged commit's `VERSION` and successful main CI, and checks immutable release metadata plus downloaded asset checksums before writing `release/verified/<tag>` on the tag commit.
- Workflow permissions are least-privilege. The release workflow has no tag, Release, registry, package-publication, or deployment write path. Tests protect these behaviors and exercise unsafe/malformed inputs without external network access.
- `plans/RELEASING.md` and `docs/release.md` no longer claim that merge automatically tags or publishes a release.

## Scope and approval boundaries

No live GitHub write, tag creation, public Release, registry push, package
publication, deployment, or paid API call is part of this task. Workflow
reconciliation and dispatch permissions are scoped to bot-owned release PRs
and candidate validation; the published verifier's only write is the
completion status after immutable-release and asset-checksum verification.

## Evidence

Upstream task: 8 (`vertical-event-slice`).

Files changed: `.agents/skills/skill-distiller/SKILL.md`,
`.github/release-notes-template.md`, `.github/workflows/auto-release.yml`,
`.github/workflows/release.yml`, `.github/workflows/verify-release.yml`,
`do-harness.toml`, `docs/release.md`, `plans/090-release-control-plane.md`,
`plans/README.md`, `plans/RELEASING.md`, `scripts/check-release-preflight.sh`,
`scripts/release-assets.ts`, `scripts/release-check.ts`,
`scripts/release-identity.ts`, `scripts/release-manager.sh`,
`scripts/release-pr.ts`, `scripts/test/release-assets.test.ts`,
`scripts/test/release-check.test.ts`, `scripts/test/release-identity.test.ts`,
`scripts/test/release-manager.test.ts`, `scripts/test/release-pr.test.ts`, and
`scripts/test/release-workflow.test.ts`.

- Security review (2026-12-08): no unresolved findings after follow-up. The
  candidate validation step now unsets `GH_TOKEN` before invoking
  `scripts/release-notes.sh` from the checked-out payload; the follow-up
  review confirmed the helper does not inherit the token. Review covered the
  release workflows, identity/PR/asset/preflight/manager helpers, tests, and
  operator docs. Read-only; no live GitHub settings or publication state was
  checked.

### Verification (2026-12-08)

- `npx vitest run scripts/test/release-*.test.ts scripts/test/invariant-enforcement.test.ts scripts/test/tenant-scope.test.ts scripts/dev-harness/test/stale.test.ts scripts/dev-harness/test/sensors.test.ts scripts/dev-harness/test/cli.state.test.ts scripts/dev-harness/test/harness-config.test.ts packages/server/test/mcp.test.ts` — PASS (13 files, 100 tests).
- `npx vitest run --config vitest.unit.config.ts tests/security/cross-tenant.test.ts tests/security/cross-tenant-scope.test.ts` — PASS (2 files, 19 tests).
- `npm run policy` — PASS (6 checks, 0 findings); `npm run check:fast` — PASS (10/10).
- `npm run verify` — PASS (full check, 13/13; coverage and unit tests passed; statements 86.44%, branches 80.14%, functions 86.87%, lines 88.37%).
- `npm run signals -- verify --set feedback` — PASS (10/10); `npm run signals -- verify --set verification` — PASS (13/13); `npm run signals -- verify --set release` — PASS (15/15, including release preflight).
- `do-harness verify --record --set verification --task 8 --output /tmp/do-sift-rel-01-final-verification.json` — PASS (13/13); `do-harness status --set verification --evidence /tmp/do-sift-rel-01-final-verification.json` — green/current; `do-harness task done 8` — PASS.

- Post-rebase, the initial `npm run verify` failed because
  `.github/workflows/release.yml` retained conflict markers. The preflight
  checkout now disables credential persistence and retains main's current
  setup-node and Trivy pins. Trace 5 was recorded under
  `release-control-plane-2026-12-08`; the subsequent full verification and
  task-scoped verification passed.

### PR #263 analyzer follow-up (2026-12-08)

- CodeQL review found no exploitable cache-poisoning path: the resolver binds candidate identity to current green `main`, and GitHub cache scope excludes untrusted PR writes. To remove the static taint path, `preflight` and `validate` now check out the resolver-validated `github.sha` and do not enable npm caching; the workflow contract test asserts both constraints. Release validation may take longer without the npm cache.
- Applied code fixes for the 55 Codacy findings reported on the original PR head without disabling analyzers or weakening release gates. `npm run verify` — PASS (13/13 project checks; 16 test files, 124 tests; statements 86.44%, branches 80.14%, functions 86.87%, lines 88.37%).
- The first follow-up head `652c59c` received Codacy findings in
  `scripts/policy.ts`, `scripts/release-assets.ts`, and
  `scripts/tenant-scope.ts`; those were fixed in commit `c635f14d20`.
- Codacy on `c635f14d20` reported four findings: forbidden non-null
  assertions in the policy and tenant analyzers and unhandled async checksum
  errors. The follow-up resolves them without suppressions. Focused tests
  (`npx vitest run scripts/test/release-assets.test.ts
scripts/test/invariant-enforcement.test.ts scripts/test/tenant-scope.test.ts`)
  — PASS (3 files, 16 tests); `npm run check:fast` — PASS (10/10); latest
  `npm run verify` — PASS (13/13 checks; 16 files, 124 tests; statements
  86.44%, branches 80.14%, functions 86.87%, lines 88.37%).
- On `c635f14d20`, CodeQL, Analyze, analytics, and SBOM passed; Codacy failed
  with four findings while platform checks were pending. No tag or publication
  operation occurred.
- Codacy on PR head `9a6844a` resolved those four findings but added
  `ESLint8_security-node_detect-unhandled-async-errors` at
  `scripts/release-assets.ts:92`. The verifier now returns validation errors
  as values and catches asynchronous failures; the CLI preserves the error
  message and nonzero exit.
- Focused tests (`npx vitest run scripts/test/release-assets.test.ts
scripts/test/release-workflow.test.ts`) — PASS (2 files, 8 tests);
  `npm run check:fast` — PASS (10/10); success/failure CLI smoke — PASS
  (`release-assets: PASS`; checksum mismatch exits 1 with expected message).
- On `9a6844a`, CodeQL, Analyze, analytics, macOS, Windows, container, and
  SBOM passed; Codacy failed and Linux Node 24/26 checks were pending.
- The error-handling change adds no trust boundary or write capability; no
  publication or tag operation occurred.
- On the `d87c7024b8` correction content, `npm run verify` — PASS
  (13/13 checks; 16 test files, 124 tests; statements 86.44%, branches
  80.14%, functions 86.87%, lines 88.37%). Feedback, release, and verification
  signal sets passed; verification status was green. The push preflight passed
  all sensors.
- PR #263 at `d87c7024b8`: Codacy, CodeQL, both Analyze jobs, Linux Node 24/26,
  macOS, Windows, analytics, container smoke, SBOM, and `verify-gate` all
  passed. No tag or publication operation occurred.

- Merge closeout (2026-12-08): `gh pr view 263 --json state,mergedAt,mergeCommit,mergedBy,url` → MERGED as `a4c4a9e82b4f4f5f4203f8d42732bb556a4b727d`; `gh pr checks 263` → all required checks PASS, including Codacy and CodeQL. No release publication or tag write occurred.

## Risks / open questions

- GitHub Actions may deliver a successful run after `main` has advanced; the
  identity check must reject stale runs and rely on the next successful run.
- Candidate status receipts prevent duplicate dispatches but are not evidence of
  public publication; only the trusted verifier's `release/verified/<tag>`
  receipt after immutable-release and asset-checksum verification may advance
  the published basis.
- `sha256sums.txt` is published with the assets, so matching hashes detect
  corruption or inconsistency but do not establish authenticity of
  co-published bytes; independent `gh attestation verify` remains a separate
  provenance check.
- The review did not validate live repository permissions or branch
  protections. The default-branch workflow and GitHub facts/status ordering
  remain trust dependencies; public publication stays a separate
  maintainer-controlled ritual.
