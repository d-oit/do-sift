# Plan 081 — Tokenless npm publishing with provenance (issue #226)

Nothing has published to npm yet; the ritual is documented before a
token-based habit can form.

| ID     | Task                                                        | Status | Evidence                                                                                                                                                                 |
| ------ | ----------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PUB-01 | Record the publish-identity decision                        | done   | `plans/adr/0012-tokenless-npm-publish.md` + short form `docs/decisions/0015-tokenless-npm-publish.md`                                                                    |
| PUB-02 | Write the publication ritual into docs/release.md           | done   | "npm publication ritual (tokenless)" section: OIDC trusted publishing, `npm publish --provenance` at the exact tag, post-publish verification receipt, no token fallback |
| PUB-03 | Cross-reference container provenance for symmetric evidence | done   | `docs/release.md` Provenance artifacts row + ritual step 2                                                                                                               |

Sources (checked 2026-11-30): [Generating provenance statements](https://docs.npmjs.com/generating-provenance-statements/); 2026 incidents (TeamPCP March, Shai-Hulud May, Red Hat worm June — valid provenance, compromised token) establish why standing tokens are eliminated rather than attested around.

## Evidence

- Files: `docs/release.md`, `plans/adr/0012-tokenless-npm-publish.md`, `docs/decisions/0015-tokenless-npm-publish.md`, `docs/decisions/README.md`, this plan, `plans/README.md`.
- Commands: `npx tsx scripts/markdown-links.ts` (links sensor) → PASS on the new relative links.
- Risks: enabling trusted publishing and the approval-gated environment are owner actions at first publish (AGENTS.md approval boundary); the ritual is a documented gate, not an executed publish.
- Status: done (docs + decision; execution owner-gated).
