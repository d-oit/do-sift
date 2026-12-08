# Release candidate v0.1.0 — checklist and receipts

Status: **candidate assembled and validated; NOT published.** Publishing
(git tag, GHCR push, npm publish, deployment) is a separate approval-gated
step per AGENTS.md. Prepared 2026-09-14 via the `prepare-release` skill
(OPS-04, plans/005-007-brw-cmp-later.md).

## Candidate identity

| Field         | Value                                                                                                                                                           |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Version       | 0.1.0                                                                                                                                                           |
| Commit (SHA)  | `485ed75d99338cb8cea830f24b6758754807d820` (main)                                                                                                               |
| release:check | PASS — versions consistent, lockfile in sync, `## [0.1.0]` changelog entry present, migration chain applies from the empty fixture, tag `v0.1.0` does not exist |
| Full check    | PASS — all 7 steps on the exact SHA (prettier, eslint, typecheck, policy, skills, tests, evals)                                                                 |

## Artifacts (local, `dist/release/v0.1.0/` — gitignored)

| Artifact        | Reference / digest                                                                                                                                                                                         |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Container image | `do-sift:v0.1.0` — image ID `sha256:4f709352009e7ed767e4760ac0fb59fa01e8e3a6215666ac7bdfc5b4b4d149b7` (local build; registry digest materializes at push)                                                  |
| Source archive  | `do-sift-v0.1.0-src.tar.gz` — `git archive` of the candidate SHA                                                                                                                                           |
| SBOM            | `sbom-cdx-0.1.0.json` — CycloneDX 1.5 from `npm sbom` (lockfile-level)                                                                                                                                     |
| Checksums       | `sha256sums.txt` (SHA-256 over the archive and the SBOM)                                                                                                                                                   |
| Provenance      | Not recorded locally; SLSA/buildx provenance attestations are produced at the publish push (`docker buildx --provenance=mode=max`); npm provenance per the tokenless publication ritual below (issue #226) |

Image build detail: `npm run eval:offline` runs **inside** the image at
build time and passed there — the deterministic suite (0 network, 0 model
calls, local ONNX) is the image payload, per the Dockerfile header and
INV-006. The offline eval suite is an honesty gate, not a quality claim.

## Migration notes

Migrations 0001–0005 apply forward-only (release:check validated the chain
from the empty fixture):

- `0001_owners.sql` — owner model
- `0002_core_tables.sql` — documents, passages, requests, answers, feedback, episodes, jobs, usage_ledger
- `0003_usage_ledger_expires_at.sql` — budget reservation expiry
- `0004_passages_fts.sql` — FTS5 index (bm25 retrieval)
- `0005_passage_embeddings.sql` — passage embeddings (hybrid retrieval; RET-02)

All are additive; no destructive statements. First deployment starts from
an empty database and applies 0001→0005 in order. Existing dev databases
migrate forward in place.

## Rollback

First release — **no previous deployed image digest exists** to roll back
to; rollback means "do not deploy" or redeploy whatever artifact (if any)
preceded this outside this repo's records. All migrations in this release
are additive, so a rollback of the image leaves the database compatible
with the previous schema; if data must be reverted, use the OPS-01
backup/restore procedure (`docs/deployment.md`) — restore from a
pre-migration snapshot rather than down-migrating (no downgrade scripts
exist).

## Open risks at candidate time

See `plans/risks.md` for the full register. The ones that bear on this
candidate specifically:

- **R-06** — citation validation proves existence against stored evidence,
  not entailment: no answer-quality claims are made anywhere; the QUAL
  (manual eval) gate remains the only source of quality statements.
- **R-08** — no independent security review yet; the candidate carries the
  security negative-test suites (CORE-10) and the policy/CI guardrails,
  but single-maintainer review limits stand.
- **Packaging caveat** — the server entrypoint under `apps/` is still
  pending; the image CMD currently runs the offline verification suite
  (per the Dockerfile header). This is a verification image, not yet a
  deployable service image; `docs/deployment.md` documents the interim
  composition.
- The pre-existing local image `do-sift:0.1.0-rc` (`2608fa09c9f7`) was
  built from the pre-commit working tree and is **superseded** — it must
  not be used as the candidate.

## npm publication ritual (tokenless — issue #226)

Nothing has published to npm yet (`package.json` is `private: true`). The
first publish must not create a standing credential. The documented ritual,
recorded in [`plans/adr/0012-tokenless-npm-publish.md`](../plans/adr/0012-tokenless-npm-publish.md)
(short form: [`docs/decisions/0015-tokenless-npm-publish.md`](decisions/0015-tokenless-npm-publish.md)):

1. **Trusted publishing (OIDC), not tokens.** Configure the npm package to
   publish from a dedicated GitHub Actions environment whose OIDC trust
   policy is bound to the exact workflow and ref. No npm token — classic or
   granular — exists on the publishing account; a maintainer account holding
   both trusted publishing and a live token is still compromised by the token
   (the March 2026 TeamPCP campaign failure mode). The GitHub-side
   environment reuses the approval-gated pattern already used for releases.
2. **Publish with provenance.** The publish step runs
   `npm publish --provenance` from GitHub Actions on the exact released tag
   (never `main` HEAD), so the registry records a SLSA-style attestation
   linking tarball digest → commit SHA → workflow run, with a Rekor
   transparency-log entry. Container-side symmetry: the image publish keeps
   `docker buildx --provenance=mode=max` and its verification step, so both
   artifact families carry the same evidence shape.
3. **Post-publish verification receipt.** After publishing, verify and record:
   `npm view <pkg>@<version>` (dist-tags + attestations present) and
   `npm audit signatures`. The verification output is appended to the release
   receipts — "published" is a claim with a stored check, not an exit status.
4. **No token fallback.** If trusted publishing is unavailable at publish
   time, the publish waits; it is never done "just this once" with a token.

## CI evidence for the candidate (issue #230)

A dispatch of the `release` workflow produces the
`release-candidate-<sha>` artifact as an evidence bundle: `candidate.txt`
(identity), `image-digest.txt`, `sbom.json`, `container-scan-report.txt`
(fixable HIGH/CRITICAL gate, issue #225), `coverage/coverage-summary.json`,
release notes, checksums, and the `.do-harness/` release-set receipts. The
artifact is private to the repository's Actions run; it is not a GitHub
Release or registry publication.

## Release pipeline (plan 090, upstream parity)

`plans/RELEASING.md` is the operator runbook. `auto-release.yml` runs only
after a successful `ci.yml` run on `main`, verifies that its exact SHA remains
current and green, reconciles bot-owned release PRs, and dispatches candidate
validation for a merged version change. `release.yml` checks out trusted
`github.sha` for candidate/dry-run validation; the resolver requires candidate
identity to match that dispatch SHA. Verified recovery rechecks the immutable
release receipt and skips execution of historical tag code.

`verify-release.yml` accepts only a `repository_dispatch`, so its workflow
code comes from the default branch. It resolves the tag from the remote,
checks the tag commit's `VERSION`, successful main CI, immutable Release
metadata, exact asset names, and downloaded payload checksums before writing
the completion receipt. No workflow creates or moves tags or GitHub Releases,
publishes to npm/GHCR, or deploys. `release-preflight` remains part of the
`do-harness.toml` release set.
