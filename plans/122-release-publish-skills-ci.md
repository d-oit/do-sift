# Plan 122 — Release publication parity and do-harness skill checks in CI

Status: done (2026-12-22; REL-02/SKL-01/DOC-01). Owner: maintainer.

Owner: maintainer (publication approved for this slice; npm stays opt-in via
`vars.PUBLISH_NPM`). Method: `vertical-event-slice`.

## Context

Plan 087 and plan 090 ported the upstream `d-o-hub/do-harness` release control
plane but stopped before publication: `release.yml` validated a candidate and
uploaded private evidence, while tag creation, GitHub Release assets, GHCR
images, and npm packages stayed manual and approval-gated (`AGENTS.md`). The
GitHub workflows also never used the upstream `do-harness` CLI skill commands;
only the first-party `skills-check.ts` sensor ran inside `npm run verify`.

The owner approved implementing both gaps on 2026-12-22 (workflow edit and
release publication).

## Tasks

| ID     | Task                                                                                                                                                                                                        | Method / gate                                             | Status |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------ |
| REL-02 | Publish a validated candidate: non-force tag at the validated SHA, GitHub Release with the exact asset set, GHCR image with provenance, opt-in tokenless npm publish, and verification dispatch afterwards. | `vertical-event-slice`; `tests`, `policy`, `verification` | done   |
| SKL-01 | Install the pinned upstream `do-harness` CLI in the Linux CI check job after checksum and attestation verification; run guide lint and a deterministic skill discovery assertion.                           | `vertical-event-slice`; `tests`, `policy`, `skills`       | done   |
| DOC-01 | Update the release runbook, candidate doc, `prepare-release` skill, `AGENTS.md`, CHANGELOG, and plan index.                                                                                                 | `skills`, `links`, `governance`                           | done   |

## Acceptance

- REL-02: only `publish` (and the opt-in `npm-publish` job) can write release
  artifacts; both run only in candidate mode after `preflight` and `validate`
  succeed. The publish job re-verifies that the validated SHA is still current
  green `main`, creates the tag without force, verifies the exact release asset
  set before upload, creates an immutable GitHub Release, and pushes the GHCR
  image with build provenance. No `--clobber`, `release edit`, or force tag
  update exists. The npm job has no token path and fails closed unless
  `vars.PUBLISH_NPM` is `true`, `private` is `false`, and trusted publishing
  prerequisites hold. After publication, `candidate-receipt` dispatches
  `verify-release`; a failed validation writes nothing.
- SKL-01: the CI check job downloads the pinned `do-harness` release only after
  SHA-256 checksum and GitHub attestation verification, then runs
  `do-harness lint` and asserts that `do-harness skills suggest` ranks
  `prepare-release` first for the release query before the canonical
  verification step.
- DOC-01: runbook, `docs/release.md`, skill, CHANGELOG, and generated plan
  status agree with the implemented behavior.

## Evidence

### REL-02 / SKL-01 / DOC-01 evidence (2026-12-22)

Files changed: `.github/workflows/ci.yml`, `.github/workflows/release.yml`,
`scripts/release-check.ts`, `scripts/test/release-workflow.test.ts`,
`scripts/test/skills-workflow.test.ts`, `.agents/skills/prepare-release/SKILL.md`,
`AGENTS.md`, `CHANGELOG.md`, `docs/release.md`, `plans/RELEASING.md`,
`plans/README.md`, `plans/122-release-publish-skills-ci.md`,
`docs/plan-status.md`.

Commands and results:

- `npx vitest run scripts/test/release-workflow.test.ts
scripts/test/skills-workflow.test.ts scripts/test/release-identity.test.ts
scripts/test/release-assets.test.ts scripts/test/release-check.test.ts
scripts/test/release-manager.test.ts scripts/test/release-pr.test.ts
scripts/test/ci-contract.test.ts scripts/test/skills-check.test.ts` — PASS
  (9 files, 95 tests; `release-workflow` 10, `skills-workflow` 4).
- `npm run policy` — PASS (6 checks, 0 findings).
- `npx tsx scripts/skills-check.ts` — PASS (13 skills validated).
- `npx tsx scripts/markdown-links.ts` — PASS (197 files, 264 links, 1314 headings).
- `do-harness lint` with 0.12.0 binary — exit 0 (0 errors, 13 advisory
  `skill-without-sensor` warnings); `do-harness skills suggest --query
"assemble and validate a release candidate" --limit 3 --format json` — first
  candidate `prepare-release`.
- `gh api repos/d-o-hub/do-harness/releases/latest` — latest tag `v0.12.0`;
  downloaded `do-harness-v0.12.0-x86_64-unknown-linux-musl.tar.gz`, SHA-256
  checksum OK, `gh attestation verify` OK.
- `npm run check:fast` — PASS (11/11: prettier, eslint, typecheck, policy,
  staged-ts-size, tenant-scope, guardrails, skills, governance, links, deps).

Risks / open questions:

- The publish job rebuilds the container image from the validated commit for
  the provenance-attested push; the validation job scanned an earlier build of
  the same Dockerfile and lockfile. The pushed digest is the trusted workflow's
  build of the validated commit.
- A failure after tag creation but before GitHub Release publication leaves an
  existing tag without a release receipt; the resolver fails closed and the
  workflow never moves or re-creates the tag. A maintainer decides the repair
  (for example a follow-up patch release).
- npm publication needs owner-side one-time setup (bootstrap package name,
  trusted publisher, remove `private: true`, set `vars.PUBLISH_NPM=true`); the
  job fails closed until then.
- The CI skill step verifies the upstream attestation from another repository
  with `attestations: read` on the check job; the pin `0.12.0` must be bumped
  manually after checksum/attestation verification.
- No live publication was run from this slice; only local workflow contract
  tests and repository checks.
