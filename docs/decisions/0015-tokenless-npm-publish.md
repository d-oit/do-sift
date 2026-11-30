# 0015 — Tokenless npm publishing with provenance

**Decision:** npm publication is tokenless from the first publish: OIDC
trusted publishing from a dedicated GitHub Actions environment, published
with `npm publish --provenance` at the exact released tag, verified
afterwards (`npm view` + `npm audit signatures`) as part of the release
receipts. No classic or granular npm token is kept on the publishing
account, and there is no token fallback. Container images keep symmetric
evidence via `docker buildx --provenance=mode=max`.

**Why:** standing publish credentials defeat registry-side defenses — every
major 2026 npm supply-chain incident (TeamPCP, Shai-Hulud, the Red Hat worm)
ran through a token; provenance alone does not help when the build identity
is a live token. Provenance is also the expected trust signal downstream
(SLSA Build L2, verified badge, `npm audit signatures`).

**Cost:** publishes must happen from GitHub Actions with an approval-gated
environment; if OIDC trusted publishing is unavailable, the publish waits.

Long-form: [`plans/adr/0012-tokenless-npm-publish.md`](../../plans/adr/0012-tokenless-npm-publish.md);
ritual: `docs/release.md` ("npm publication ritual").
