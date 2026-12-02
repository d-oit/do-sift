# RELEASING — do-sift release runbook (Node adaptation of upstream do-harness)

Releases are cut from `main` by tagging a commit whose `VERSION` is that tag:
the tag must equal the version, and the preflight fails otherwise. In the
ordinary case the tag is created _for_ you — `auto-release.yml` derives the
next version from the conventional commits, opens a release pull request, and
tags it once that pull request is merged. Nothing publishes unless the tagged
commit passes the full release set. The publish job is intentionally absent:
publication (tag push to GHCR/npm, deployment) is a separate approval-gated
step per AGENTS.md.

## One-time setup

No new secret. `prepare` needs `contents: write` (push the release branch) and
`pull-requests: write` (close a superseded proposal); `ship` needs
`contents: write` and `actions: write` (tag and dispatch).

## Cutting a release

1. Push to `main`. The strict `main` gate (`verify.yml` / `verify-gate`) must
   be green for the exact commit.
2. After ≥3 release-worthy commits since the last tag, `auto-release.yml`
   derives the next version (`scripts/release-manager.sh next`, next_version
   rules in plan 087) and opens — or refreshes — a `chore(release): vX.Y.Z`
   pull request that applies it (`release-manager.sh prepare`).
   `force=true` dispatch releases a smaller batch but still needs the green
   main gate.
3. A maintainer merges the release PR. Merging tags the version and starts
   `release.yml` after the next successful main gate.
4. To override the derived version, edit `VERSION` in the release PR before
   merge (`ship` tags whatever version is on `main`). A later push to `main`
   re-derives and force-pushes, discarding the edit — merge promptly.

## Releasing by hand

```bash
gh workflow run auto-release.yml --ref main -f force=true   # open/refresh release PR
gh workflow run release.yml --ref main -f sha=<main-sha> -f version=<x.y.z>
```

An untagged `release.yml` dispatch is a dry run: it validates, builds,
dogfoods, checksums, and composes notes, but never tags or publishes.

## Modes (release.yml)

- `sha` + `version`, tag absent → candidate: validate, build, dry-run notes.
- `sha` + `version`, tag `v<version>` already at `sha` → tagged recovery:
  reuse the immutable Release, never move the tag.
- Neither → dry run on the workflow commit.

## Preflight (offline, read-only)

```bash
bash scripts/check-release-preflight.sh            # pins agree (offline)
bash scripts/check-release-preflight.sh --release  # + target not yet published
```

Pins: `VERSION` == `package.json` version == `CHANGELOG.md ## [x.y.z]`.
A mismatch names every pin that disagrees.

## Release notes

Seeded in the release PR (`release-notes.sh seed vX.Y.Z` → `docs/releases/vX.Y.Z.md`,
byte-identical to the template until edited). The `release` job composes the
body (`release-notes.sh compose`) from that header plus the generated
changelog regrouped by conventional-commit type, and `release-notes.sh check`
refuses a body missing Breaking changes / Install / Verify / Requirements /
Known limitations / Changes.

## Verifying a published release

- Tag peels to the released commit; Release exists with exactly the expected
  assets; every asset matches `checksums.txt`.
- `gh attestation verify <asset> --owner d-oit` for build provenance.
- Completion receipt: `release/verified/<tag>` status on the tagged commit.
