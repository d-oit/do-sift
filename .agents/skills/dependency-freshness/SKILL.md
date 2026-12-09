---
name: dependency-freshness
description: Triage scheduled dependency advisories, decide patch/minor/major handling, and record an owned exception without weakening the offline gates.
---

# dependency-freshness

Use when a scheduled advisory scan fails, Dependabot opens a grouped PR, or a
direct dependency is deprecated. The gate is severity **and** exploitability,
not raw advisory count.

## Triage flow

1. Identify the package, affected version, direct/transitive path, and available
   fix from the audit and `package-lock.json`. Check whether the vulnerable
   path is reachable in the enabled runtime or install path; severity alone
   does not establish exploitability.
2. If a patched version fits the existing range, update it and inspect the
   lockfile diff. For a transitive finding, first check whether updating its
   parent resolves it.
3. Use a root `overrides` entry only when no suitable parent update exists and
   a patched transitive version is compatible with its consumers. Verify the
   resolved tree and affected tests, then record the override's removal
   condition (plan 051). Do not force an incompatible major with an override.
4. If the fix requires a major or another compatibility change, plan it as a
   separate upgrade. If no safe fix exists, remove or disable the vulnerable
   path, or block the change; wait for upstream only with an evidenced
   mitigation and a time-bounded exception.
5. High/critical findings without a valid, unexpired exception fail the scan.
   An exception needs an owner, a rationale that explains bounded exposure or
   mitigation, and an expiry no later than 90 days. Moderate/low/info findings
   are reviewed as notes per `docs/dependency-maintenance.md`.
6. A version pin is not a security fix: the lockfile already records exact
   resolved versions. Never pin a known-vulnerable version to silence an
   advisory.

## Procedure

1. Read `docs/dependency-maintenance.md` and the current
   `policies/dependency-exceptions.json`. Do not add an exception before
   checking whether the vulnerable path is reachable.
2. Run `npm run check:fast`. The `deps` step proves the lockfile is
   reproducible and in sync with every workspace manifest; a lockfile-only
   change that skips it is not verified. The same sensor warns (never fails)
   when installed `node_modules` versions differ from the lockfile — the
   fix is `npm ci`, not a manual version alignment. It also notes whether
   `ONNXRUNTIME_NODE_INSTALL_CUDA=skip` is set: CPU-only installs must keep
   that env var in CI and the Dockerfile (plan 089), because the deprecated
   `.npmrc` key it replaced stops working in the next npm major.
3. For a patch/minor update, run the focused test for the affected package,
   then `npm run signals -- verify --set feedback`. Runtime, native bindings,
   migrations, policy, auth, and provider behaviour require the full
   `npm run check` plus `npm run build` — never auto-merge them.
4. For a major update, write a plan row first (`plans/`), state the compatibility
   risk, and keep the upgrade in its own change. Do not combine it with feature
   work.
5. If the finding is a false positive or upstream-blocked, add an exception
   with severity rationale, owner, and an expiry date no later than 90 days.
   A stale exception must fail review, not linger.
6. Record evidence in the plan row: command, result, and the advisory id.
   Regenerate `npm run sbom` when a release candidate's dependency set changed.

## npm command selection

- `npm update <pkg>` selects a newer version allowed by the existing semver
  ranges and dependency constraints, updating the installed tree and lockfile.
  Use it for a lockfile refresh when the current direct range already admits
  the fix; by default it does not change that range in `package.json`. Add
  `--save` only when intentionally updating the direct range too.
- `npm install <pkg>@<range>` deliberately adds or changes a direct dependency;
  it saves the package specification to `package.json` and updates the lockfile
  by default. With no package argument, `npm install` uses a consistent
  lockfile, but may resolve and rewrite it if the manifest and lock disagree.
- `npm ci` removes `node_modules`, installs the exact lockfile, fails when the
  manifest and lock disagree, and never writes either file. Use it to reproduce
  CI after a dependency change, not to select versions.
- Do not run `npm audit fix` blindly. Inspect the proposed lockfile changes and
  keep major or compatibility-sensitive updates in their own planned change.

## Example time-bounded exception

The current `DEP-TAR-2026-12` entry in
`policies/dependency-exceptions.json` is a concrete example: high-severity
`tar@7.5.22` (`GHSA-25mm-r35j-6hgm`), with the CUDA postinstall path mitigated
by `ONNXRUNTIME_NODE_INSTALL_CUDA=skip`, owned by `do-sift maintainers`, and
expiring `2027-03-04`. This dated record is illustrative, not a copy-forward
waiver; recheck the audit, mitigation, owner, and expiry for every new entry.

Never edit `scripts/deps-check.ts`, `scripts/policy.ts`, or an exception expiry
just to make the sensor pass. Fix the cause or document the accepted risk.
