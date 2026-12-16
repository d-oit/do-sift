# RELEASING — do-sift release runbook (Node adaptation of upstream do-harness)

Release preparation begins only after `ci.yml` succeeds for the exact commit
that is still `main`. `auto-release.yml` reconciles bot-owned release PRs and
dispatches validation for a merged version change. A release PR merge never
creates or moves a tag or GitHub Release. Candidate artifacts are private
Actions evidence only; publishing (tag, GitHub Release, GHCR/npm, deployment)
remains a separate maintainer-approved ritual under `AGENTS.md`.

The published basis advances only after the release tag, immutable GitHub
Release assets, checksums, and `release/verified/<tag>` completion receipt
agree. Missing or unreadable GitHub facts stop the release workflow.

## One-time setup

No new secret. `auto-release.yml` uses scoped `contents: write` and
`pull-requests: write` to update only bot-owned reserved release PRs, and
`actions: write` only for candidate dispatch. The candidate workflow has
read-only repository access plus `statuses: write` for retryable candidate
receipts; it has no tag, Release, package, registry, or deployment write.
`verify-release.yml` is triggered only by `repository_dispatch` from the
default branch; it has contents/actions read and `statuses: write` solely
for the post-verification completion receipt.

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
3. A maintainer reviews and merges the release PR. After the merged version
   change passes the same exact-main CI gate, the workflow dispatches one
   candidate validation for that SHA and version. The candidate job checks
   out the current trusted dispatch SHA before `npm ci`; candidate validation
   emits private evidence and records a retryable candidate status. No tag or
   public Release is created.
4. A maintainer may dispatch `release.yml` on `main` with `sha` and `version`
   to rerun candidate validation. The resolver rejects stale SHAs, malformed
   inputs, non-green main, and any tag/release mismatch. It never executes
   workflow inputs as shell source. Verified recovery rechecks the immutable
   release receipt and skips historical tag code.

## Releasing by hand

```bash
gh workflow run release.yml --ref main -f sha=<main-sha> -f version=<x.y.z>
```

An untagged dispatch with neither input is a dry run on the current green
`main`. It validates the exact payload and produces private candidate
evidence; it does not tag or publish.

## Modes (`release.yml`)

- `sha` + `version`, matching tag absent → candidate validation for the exact
  current green `main` SHA.
- `version`, with an existing `v<version>` tag, immutable Release, and
  `release/verified/<tag>` receipt → recovery verification; the resolver
  validates the receipt and exits without running historical tag code.
- Neither input → dry run on the current green `main`.
- A tag at another SHA, missing completion receipt, stale main SHA, or
  unreadable GitHub fact fails closed.

Candidate runs may be retried after failure. Successful or active runs are
deduplicated by the candidate status receipt; that receipt does not prove a
public release.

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
limitations / Changes sections.

## Verifying a published release

After the separate maintainer-approved publication ritual, dispatch the
verifier from trusted default-branch workflow code:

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
  validation receipt, not evidence of publication.
