# RELEASING — do-sift release runbook (Node adaptation of upstream do-harness)

Release preparation begins only after `ci.yml` succeeds for the exact commit
that is still `main`. `auto-release.yml` reconciles bot-owned release PRs and
dispatches a candidate for a merged version change. A released candidate
(`release.yml`, plan 122) validates first, then creates the tag, the GitHub
Release, the GHCR image, and — when `vars.PUBLISH_NPM` is `true` — the npm
package for that exact commit. Deployment is still a separate,
maintainer-approved step under `AGENTS.md`.

The published basis advances only after the release tag, immutable GitHub
Release assets, checksums, and `release/verified/<tag>` completion receipt
agree. Missing or unreadable GitHub facts stop the release workflow.

## One-time setup

- Enable **Release immutability** (repository Settings → General → Releases).
  It applies to future releases, and the workflow creates the Release with
  all assets in one `gh release create` call.
- GHCR publication uses the workflow `GITHUB_TOKEN` (`packages: write` in the
  publish job) and needs no secret. The first publish creates the
  `ghcr.io/d-oit/do-sift` package; confirm its visibility in the repository
  package settings.
- npm publication is off by default. To enable it:
  1. Bootstrap the `do-sift` package name once with a maintainer-authenticated
     publish, and configure its npm Trusted Publisher for repository
     `d-oit/do-sift`, workflow `release.yml`, no environment
     ([tokenless ritual](../docs/release.md), [ADR 0012](adr/0012-tokenless-npm-publish.md)).
  2. Remove `"private": true` from the root `package.json` in a reviewed
     change, then set the repository variable `PUBLISH_NPM` to `true`.
  3. Keep every npm token revoked; the workflow has no token fallback.

`auto-release.yml` uses scoped `contents: write` and `pull-requests: write` to
update only bot-owned reserved release PRs, and `actions: write` only for
candidate dispatch. `verify-release.yml` is triggered only by
`repository_dispatch` from the default branch; it has contents/actions read
and `statuses: write` solely for the post-verification completion receipt.

## Cutting a release

1. A successful `ci.yml` run on `main` triggers `auto-release.yml`. It
   independently verifies that the run SHA is still `origin/main` and that
   GitHub reports a successful `ci.yml` push run for that exact SHA.
2. After at least three release-worthy commits since the last verified
   release, the workflow derives the next version and opens or refreshes a
   `chore(release): vX.Y.Z` PR. It closes only superseded PRs authored by
   `github-actions[bot]`, based on `main`, from this repository, under the
   reserved `release/vX.Y.Z` branch namespace. It never overwrites an
   unowned branch.
3. A maintainer reviews and merges the release PR. That merge approves the
   publication for the resulting green `main` commit. After the merged
   version change passes the same exact-main CI gate, `auto-release.yml`
   dispatches one candidate for that SHA and version.
4. `release.yml` candidate mode runs in order:
   - `resolve` validates trigger, ref, identities, and candidate receipt;
   - `preflight` checks version pins and the strict `release` signal set;
   - `validate` runs `release:check`, `check`, build, image build and Trivy
     scan, coverage, SBOM, release notes, checksums, and uploads the private
     `release-candidate-<sha>` evidence artifact;
   - `publish` re-verifies that the validated SHA is still current green
     `main`, assembles and verifies the exact release asset set, creates
     `refs/tags/vX.Y.Z` without force, publishes the GitHub Release, and
     pushes `ghcr.io/d-oit/do-sift:<tag>` and `:latest` with
     `--provenance=mode=max`;
   - `npm-publish` (only when `vars.PUBLISH_NPM == 'true'`) publishes with
     `npm publish --provenance` through OIDC trusted publishing and verifies
     `npm view` afterwards;
   - `candidate-receipt` records `release/candidate/<tag>` and, after a
     successful publish job, dispatches `verify-release` for the tag.
5. `verify-release.yml` runs from trusted default-branch code, resolves the
   remote tag, checks the tagged commit's `VERSION`, successful main CI,
   immutable Release metadata, exact asset names, and downloaded checksums.
   Only a passing run writes `release/verified/<tag>`; that receipt advances
   the published basis for the next release PR.
6. A maintainer may dispatch `release.yml` on `main` with `sha` and `version`
   to publish a candidate for the current green `main` after a failed run.
   The resolver rejects stale SHAs, malformed inputs, non-green main, and any
   tag/release mismatch. It never executes workflow inputs as shell source.

## Releasing by hand

```bash
gh workflow run release.yml --ref main -f sha=<main-sha> -f version=<x.y.z>
```

An untagged dispatch with neither input is a dry run on the current green
`main`. It runs preflight and validation and uploads private evidence only;
it does not tag or publish.

## Modes (`release.yml`)

- `sha` + `version`, matching tag absent → candidate validation, then
  publication of the exact validated commit.
- `version`, with an existing `v<version>` tag, immutable Release, and
  `release/verified/<tag>` receipt → recovery verification; the resolver
  validates the receipt and exits without running historical tag code.
- Neither input → dry run on the current green `main`.
- A tag at another SHA, missing completion receipt, stale main SHA, or
  unreadable GitHub fact fails closed. A candidate superseded while it was
  validating also fails closed at the publish re-check and writes nothing.

Candidate runs may be retried after failure while the candidate receipt is
`failure`. Successful or active runs are deduplicated by the candidate status
receipt. Once a tag exists without a release receipt, recovery requires a
maintainer decision; the workflow never moves or re-uploads an immutable
Release.

## Preflight (offline, read-only)

```bash
bash scripts/check-release-preflight.sh            # pins agree (offline)
bash scripts/check-release-preflight.sh --release  # + target not yet published
```

Pins: `VERSION` == `package.json` version == `CHANGELOG.md ## [x.y.z]`.
A mismatch names every pin that disagrees.

## Release notes

Seeded in the release PR (`release-notes.sh seed vX.Y.Z` →
`docs/releases/vX.Y.Z.md`, byte-identical to the template until edited).
Candidate validation composes the notes body from that header plus the
generated changelog regrouped by conventional-commit type, then checks the
required Breaking changes / Install / Verify / Requirements / Known
limitations / Changes sections. The same checked notes become the GitHub
Release body.

## Verifying a published release

The release candidate dispatches the verifier automatically after the publish
job succeeds. To verify or re-verify a published release by hand, dispatch
the verifier from trusted default-branch workflow code:

```bash
gh api --method POST repos/d-oit/do-sift/dispatches --input - <<'JSON'
{"event_type":"verify-release","client_payload":{"tag":"vX.Y.Z"}}
JSON
```

The verifier resolves the remote tag and checks the tagged commit's
`VERSION`, a successful `ci.yml` push run on `main`, immutable non-draft
release metadata, the exact asset set, and the checksums for downloaded
payload assets. Only a passing run writes `release/verified/<tag>` on the
tagged commit. It never executes code from the tag.

### Verification retries

Verification runs for the same repository and release tag share one
concurrency group. Different tags run independently. `cancel-in-progress`
stays false, so an active run is not cancelled; a retry dispatched while a
run is active waits in the queue and runs after it finishes. Only the newest
pending dispatch remains queued, so the retry owns the final verdict.

Each run validates the remote identity before writing its pending status, and
every run writes the same `release/verified/<tag>` context. GitHub returns
commit statuses newest first, and the resolver reads only the newest status
for that context; a newer pending or failure status therefore supersedes an
older success. A failed retry cannot inherit an earlier success; dispatch a
new verification run to try again.

- `gh attestation verify <asset> --owner d-oit` checks build provenance.
- The candidate workflow's `release/candidate/<tag>` status is only a
  validation and publication receipt, not proof that an external download
  consumed the release; `release/verified/<tag>` is the completion receipt.
