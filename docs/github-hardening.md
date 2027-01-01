# GitHub hardening for do-sift

Adapted from `d-oit/rust-2026-template`'s `docs/github-hardening.md`
(analyzed 2026-10-13). This is **advisory guidance**: applying branch
rulesets, enabling features, or adding `CODEOWNERS` are repository-settings
actions owned by the maintainer (see "Approval boundaries" in `AGENTS.md` —
changing `.github/workflows` also needs explicit approval). Nothing in this
file is enforced by `scripts/policy.ts`; the enforced checks are the sensor
pipeline and CI. One part **is** machine-checked: the `governance` sensor
(`scripts/codeowners-check.ts`) fails when a path in the table below has no
explicit, owned `.github/CODEOWNERS` rule, so the two cannot drift apart.

## Why

Agent-facing governance files steer what automated contributors may do.
Tampering with them silently widens a change's authority: a modified
`AGENTS.md` claims new "approved commands", a modified `plans/invariants.json`
drops a check, a modified workflow exfiltrates secrets. Protect them the way
production code protects its deploy keys.

## Sensitive paths

| Path                            | Why it is sensitive                                                   |
| ------------------------------- | --------------------------------------------------------------------- |
| `AGENTS.md`                     | Canonical agent contract (approved commands, boundaries)              |
| `plans/invariants.json`         | Machine-checked invariants (`scripts/policy.ts` maps them)            |
| `plans/adr/`                    | Accepted decisions are immutable                                      |
| `scripts/policy.ts`             | The policy sensor itself — weakening it weakens every gate            |
| `.github/workflows/`            | CI runs with credentials; org policy requires full-length SHA pinning |
| `do-harness.toml`, `.githooks/` | Sensor argv and hook entrypoints                                      |
| `.agents/skills/`               | Feedforward guidance; changes steer future agent behavior             |

## Recommended protections (owner actions)

1. **CODEOWNERS** — in place: `.github/CODEOWNERS` covers every path in the
   table above (plus itself, so the protection cannot be silently widened).
   The remaining owner action is ruleset-side: "require review from Code
   Owners" for these paths, so an unreviewed agent PR cannot merge them.
   Validate with `GET /repos/{owner}/{repo}/codeowners/errors`: an owner
   without write access makes every rule inert — that was this repository's
   state until 2026-10-27, when the stale `@doswa` handle was replaced.
2. **Branch ruleset on `main`** — active (ruleset "main"). It requires
   pull requests, blocks deletion and force-pushes, gates on Codacy
   (`code_quality`, errors) and CodeQL (`code_scanning`), and requires the
   `verify-gate` status context with the strict up-to-branches policy.
   See "Required checks" below.
3. **Pin every action by full commit SHA** with a `# vX.Y.Z` comment
   (already the repo convention — see `plans/016` for what floating tags
   cost).
4. **Fork PRs must not receive secrets** — keep workflows on
   `pull_request` (not `pull_request_target`) unless a checkout of
   untrusted code is unavoidable and reviewed.
5. **Dependency automation** — Dependabot PRs get the same scrutiny as
   agent PRs; group bumps, pin the merge policy, never auto-merge a
   runtime dependency.

## Required checks (issue #182)

The `main` ruleset requires one aggregate status context:

| Required context | What it needs                                                                                                                                                                                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `verify-gate`    | `check` (linux, Node 26 + 24: `npm run verify` + `evals:dashboard`), `analytics` (Linux 24 + 26, Windows 24), `check-windows` (build + `verify:fast` + backup suite), `check-macos` (`verify:fast` + backup suite + analytics suite on one macOS runner), `container` (build + `/healthz` smoke) |

On top of the status check, the ruleset's blocking rules cover the
security/static side: `code_quality` (Codacy, severity errors) and
`code_scanning` (CodeQL) must pass, deletion and force-pushes to `main`
are blocked, and PRs are required. `do_not_enforce_on_create` is on, so
creating a branch is never blocked by a missing check — only merging is.

**Why one macOS job.** The macOS fast verification and analytics suite run
sequentially in `check-macos` instead of requesting two independent macOS
runners. The analytics matrix therefore covers Linux Node 24/26 and Windows
Node 24; macOS still runs the same analytics test command after
`verify:fast`. GitHub documents a shared concurrency cap for standard macOS
runners and warns that starts can take longer during periods of high demand.
This reduces this workflow's concurrent macOS demand without skipping tests
or changing the strict gate.

**Why a pinned arm64 macOS image (issue #312).** `check-macos` runs on the
pinned `macos-26` arm64 image, not `macos-latest` (which migrates underneath
the workflow) and not an x86_64 label. The x86_64 images (`macos-15-intel`,
`macos-26-intel`) retire in August 2027 — actions/runner-images#13045 calls
`macos-15-intel` "the last available x86_64 image" — so a pin to either would
turn a planned label edit into a red `verify-gate` on a fixed date. The
standard arm64 runner is 3-core / 7 GB against the Intel image's 4-core /
14 GB (docs.github.com/en/actions/reference/runners/github-hosted-runners);
the measured suite duration on the arm64 image and the `timeout-minutes` it
justifies are recorded in `plans/121-macos-26-arm64-migration-312.md`, and
`scripts/test/ci-contract.test.ts` fails if the job drifts back to
`macos-latest` or an `-intel` label. A capacity-cancelled macOS job is
retried, never waived — `docs/ci-failure-triage.md`.

**Why an aggregate gate.** Matrix contexts (`check (linux, node 24)`) go
stale silently when a workflow is renamed or a matrix changes, and GitHub
then blocks every merge against a check that never reports again. The
aggregate's `needs` list is the single place a deterministic job is
registered, and `scripts/test/ci-contract.test.ts` (runs inside
`npm run check`) fails when the gate drops a job, gains a phantom job,
loses `if: always()`, or drifts from the canonical commands of #180. The
gate itself asserts each need's result is `success` — `if: always()` plus
explicit result checks mean a skipped or conditional job fails the gate
instead of producing a green aggregate over missing coverage.

**Merge queue (enabled — issue #227).** The strict up-to-date required-check
policy plus multiple PRs in flight serializes merges: after PR #1 lands, PR
#2's checks go stale and must rerun against the new main. The GitHub merge
queue replaces that race: it runs the same checks against the predicted
future state of main (each PR batched on top of queued PRs), preserving the
strict-policy guarantee without rebase-and-rerun churn. `ci.yml` now carries
a `merge_group` trigger so `verify-gate` reports on merge-group branches —
without that trigger the queue would block forever waiting for a check that
never runs. Enabling the queue is an owner action in repository settings
(_Settings → Branches → merge queue_ on the `main` ruleset; queue method
`merge`), to be applied together with this workflow change. The aggregate
`verify-gate` design carries over unchanged: exactly one context reports on
the merge group, and `scripts/test/ci-contract.test.ts` pins its shape so
the queue cannot silently lose a job. If the queue is ever disabled again,
remove the `merge_group` trigger in the same change (a trigger with no
queue is dead configuration).

**Non-required workflows.** `nightly-live` (paid live providers),
`dependency-scan` (advisory triage), `scorecard`, `sbom`, and `release`
never gate routine merges: merges must not depend on third-party uptime,
and live-provider checks are explicit opt-ins.

**Bypass.** The ruleset's only bypass actor is the repository **admin**
role in `pull_request` mode: an admin must still open a PR and takes an
explicit, logged bypass action to merge. No other role bypasses.

### Audit procedure

Run both sides after any workflow or settings change:

1. Workflow side (machine-checked): `npx tsx scripts/ci-contract.ts` —
   validates the gate job and canonical commands in `ci.yml` (also
   enforced on every PR by `scripts/test/ci-contract.test.ts` inside
   `npm run check`).
2. Settings side (owner): read the ruleset back and compare:

   ```bash
   gh api repos/d-oit/do-sift/rulesets --jq '.[] | {name, enforcement}'
   gh api repos/d-oit/do-sift/rulesets/<id> --jq '.rules'
   ```

   Confirm: enforcement `active`; `required_status_checks` lists exactly
   `verify-gate`; `non_fast_forward` and `deletion` rules present;
   `code_quality`/`code_scanning` rules present; `bypass_actors` only the
   admin role. Record the read-back in the change's issue or plan row.

## What stays out of scope

- Stealth, fingerprinting, or CAPTCHA-adjacent anything (ADR 0005).
- Automated merging of agent-authored changes to the paths above without
  human review.
- Storing credentials in the repo, workflows, or `plans/` (integrate-provider
  rule: no keys in repo).
