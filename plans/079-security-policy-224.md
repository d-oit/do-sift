# Plan 079 — Security policy: SECURITY.md + private reporting (#224)

Status: done (2026-11-29, PR #231 merged as 08fb1c9). Owner: maintainer. Issue: #224.

The repository is public and security-sensitive (multi-tenant auth,
site-access policy, browser/computer harnesses, two recorded security
reviews) but had no `SECURITY.md`: GitHub shows no "Security policy" in the
repository Security tab, OpenSSF Scorecard's Security-Policy check finds no
file, and a reporter had no documented private channel — the bug report
template even invites repro steps for fetched web content. This slice adds
the policy and points every entry document at it.

## Task IDs

| ID     | Task                                                                                                                 | Status      |
| ------ | -------------------------------------------------------------------------------------------------------------------- | ----------- |
| SEC-01 | `SECURITY.md` (root): supported versions (pre-alpha, main branch only), private-reporting instructions, in/out scope | in review   |
| SEC-02 | Link the policy from `README.md` (Security section + dev onboarding line), `CONTRIBUTING.md`, and `docs/README.md`   | in review   |
| SEC-03 | Owner action: enable GitHub Private Vulnerability Reporting (repository setting, not code)                           | owner-gated |
| SEC-04 | Optional follow-up: ADR for the disclosure policy (deferred until SEC-03 lands and the channel is proven)            | deferred    |

## Decision notes

- **Root placement.** GitHub looks in `.github`, root, then `docs/`. Root
  matches the existing community-health files (`CONTRIBUTING.md`) and is
  where the docs hub points (`../SECURITY.md`), so there is exactly one
  canonical copy.
- **Private Vulnerability Reporting as the channel.** A public repo with an
  owner-allowlist posture should not route disclosures through public
  issues or a personal email in a file. The GitHub-native private channel
  also gives the maintainer triage statekeeping for free. SEC-01 names the
  channel; SEC-03 (owner action) actually switches it on — consistent with
  `docs/github-hardening.md` being advisory for repository settings.
- **Scope list mirrors the enforced gates.** The in-scope bullets are the
  same boundaries the sensors and plans already enforce (INV-008
  cross-tenant isolation, site-access default-deny, paid-call opt-in with
  verified pricing, untrusted-content-as-data), so the policy makes no
  claims the checks do not back. The out-of-scope list states documented
  limits (`docs/deployment.md`) rather than silently ignoring them.
- **Untrusted-content note kept from the bug template.** Both templates now
  carry the same rule: URLs only, never pasted page text.

## Evidence

- Files changed: `SECURITY.md` (new), `README.md`, `CONTRIBUTING.md`,
  `docs/README.md`, this plan, `plans/README.md` (queue entry).
- Sandbox Node is v22 (< the required >=24), so `npm run check` could not
  run locally in this environment. Links were verified manually
  (all new relative links resolve: `SECURITY.md` from root docs;
  `CHANGELOG.md`, `docs/deployment.md` from `SECURITY.md`).
  CI on this PR runs the canonical `verify` gate — the `links` sensor
  (INV-009) is the enforcing check for the link additions.
- Scorecard Security-Policy check: expected to pass once merged; verify on
  the next weekly `scorecard` run.

## Open risks

- Until SEC-03 is applied, the policy names a channel that is not switched
  on. The maintainer should enable Private Vulnerability Reporting when
  merging (or before).
