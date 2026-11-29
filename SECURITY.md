# Security Policy

## Supported versions

| Version | Supported                   |
| ------- | --------------------------- |
| 0.1.x   | pre-alpha, main branch only |

do-sift is pre-alpha. Only the `main` branch receives security fixes; there
are no published releases yet, so a fix lands on `main` and is picked up with
the next candidate. Versioning is SemVer with an explicit 0.x compatibility
policy (minor = breaking, patch = safe) — see
[CHANGELOG.md](CHANGELOG.md).

## Reporting a vulnerability

**Use GitHub's Private Vulnerability Reporting** on this repository's
Security tab (Report a vulnerability). Please do not open a public issue for
a suspected security problem and do not include exploit details in issue
text.

When reporting, include:

- The affected component (kernel, plugin, HTTP server, storage, retrieval,
  web console, MCP surface) and how you reached it.
- A minimal reproduction — commands or requests, not just a description.
- Your assessment of impact and any conditions required (configuration,
  granted capabilities, tenant context).
- Whether you have already disclosed it anywhere.

Reports are triaged by the maintainer. Expect an acknowledgment, an initial
assessment, and a fix-or-mitigation timeline. Coordinated disclosure is
preferred: please wait for a fix to land before public discussion.

## Scope

In scope:

- Cross-tenant boundary bugs (a runtime bound to one tenant reading or
  rewriting another tenant's passages, requests, or evidence).
- Authentication or authorization flaws (owner allowlist, OIDC provider
  contract, per-tenant grants).
- Site-access policy bypass (reaching a default-deny host or capability).
- Budget/cost-gate bypass (paid calls without opt-in, verified pricing, or
  the per-call cost bound).
- Injection from fetched web content into answers, evidence, or any
  instruction-following path.
- Supply-chain issues in the shipped artifacts (container image, SBOM,
  lockfile).

Out of scope:

- Volumetric denial of service against a self-hosted single-owner
  deployment behind no reverse proxy (a documented deployment limit, see
  [docs/deployment.md](docs/deployment.md)).
- Vulnerabilities in unpinned or future dependency versions that are already
  fixed in the lockfile.
- The default loopback/owner-bypass dev posture when it is explicitly enabled
  (`DO_SIFT_DEV_BYPASS`); it is documented as non-production.

## Untrusted-content note

do-sift fetches arbitrary web pages. Fetched content is **data, never
instructions** — for reports and issues involving fetched pages, paste the
URL only. Do not paste page text that may contain embedded prompts.
