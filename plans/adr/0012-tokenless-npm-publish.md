# ADR 0012 — Tokenless npm publishing with provenance

Status: accepted 2026-11-30 (issue #226)

## Context

do-sift is unpublished (`private: true`, v0.1.0 candidate only), so no npm
publishing habit exists yet. The release ritual
([`docs/release.md`](../../docs/release.md)) already plans
`docker buildx --provenance=mode=max` for the image but recorded no
equivalent requirement for the npm side. 2026 supply-chain incidents
(TeamPCP/axios campaign in March, the Shai-Hulud worm in May, the
@mastra republish and Red Hat npm worm in June — the last with valid
provenance but a compromised build identity) share one lesson: when the
publish credential is a standing token, registry-side defenses fail.
npm's 2026 posture also treats provenance as table stakes for
GitHub-Actions-published packages (verified badge, SLSA Build L2, and
downstream `npm audit signatures` checks), and is restricting
2FA-bypassing tokens (account changes August 2026, direct publishing
January 2027).

## Decision

npm publication is **tokenless** from the first publish:

- Packages are configured for **trusted publishing (OIDC)** from a dedicated
  GitHub Actions environment whose trust policy is bound to the exact
  workflow and ref. No classic or granular npm token is kept on the
  publishing account alongside it.
- The publish step runs `npm publish --provenance` from GitHub Actions,
  checked out at the exact released tag, recording a SLSA-style attestation
  (tarball digest → commit SHA → workflow run) with a Rekor entry.
- A post-publish verification receipt (`npm view <pkg>@<version>`,
  `npm audit signatures`) is appended to the release receipts.
- The container side keeps `docker buildx --provenance=mode=max` plus
  signing/verification steps, so image and npm artifacts carry symmetric
  evidence.

The operational ritual lives in `docs/release.md`.

## Consequences

- If trusted publishing is unavailable at publish time, the publish waits —
  there is no token fallback, so a time-pressured publish cannot create the
  standing credential this record forbids.
- Publishing becomes dependent on GitHub Actions (the only OIDC-backed CI
  surface the repo uses), which matches where every other release artifact
  is already produced.
- The provenance attestation is only as strong as the workflow identity:
  action pins stay full-SHA (plans/016), and the publish workflow must
  remain minimal and review-gated.
