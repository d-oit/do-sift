# do-sift {{TAG}}

do-sift is a plugin-based, token-frugal web research engine ("research with
receipts"). This release ships {{TAG}}.

> Edit this header in the release pull request to describe the release — a
> highlight, a known blocker, a migration step. An untouched stub publishes
> exactly the template body.

## Breaking changes

None.

## Install

- Container: build from the tagged commit (`docker build -t do-sift:{{TAG}} .`).
- Source: `git archive` of {{TAG}} (see attached checksums).

## Verify the download

- `sha256sums.txt` (SHA-256 over every attached asset).
- `gh attestation verify <asset> --owner d-oit` (build provenance).

## Requirements

- Node >= 24 (see `.nvmrc`, Volta pin, CI matrix, Dockerfile).
- No network or model credentials needed for deterministic verification.

## Known limitations

- See `plans/risks.md` for the current risk register.

## Changes

<!-- composed from the merged pull requests since the previous tag,
     regrouped by conventional-commit type by scripts/release-notes.sh -->
