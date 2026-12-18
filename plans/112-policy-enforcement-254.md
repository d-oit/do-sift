# Plan 112 — Policy enforcement hardening (issue #254)

Status: done (2026-12-11; PEF-01–05, issue #254; PR #264 squash-merged as af7760d). Owner: maintainer. Renumbered from plan 089 on 2026-12-18 so it no longer shares a number with `089-tar-vulnerability-mitigation.md`; task IDs are unchanged (plan 034 precedent).

## Context

Issue #254 combines three independently verifiable improvements: behavioral
proof that invariant enforcers reject violations, stronger tenant-scope
coverage, and an advisory for oversized new TypeScript files.
The automated site-access freshness sensor remains deferred. PEF-05 records
a manual, offline-only policy for any future site registry; the shipped
plugin config currently contains no site-policy entries.

Current baseline:

- `scripts/policy.ts::checkInvariants` checks that each `enforcedBy` value is
  non-empty, referenced paths exist, and named policy checks are registered.
  It does not prove that the referenced check rejects a violation.
- `plans/invariants.json` currently has nine invariants. `INV-008` covers
  storage, retrieval, and CLI tenant isolation.
- `tests/security/tenant-scope-required.test.ts` checks required scope on
  retrieval, embedding, noise, and retention surfaces, including runtime
  fail-closed behavior. `tests/security/cross-tenant-scope.test.ts` covers
  retrieval and CLI isolation.
- `.githooks/pre-commit` runs the feedback sensor set. `do-harness loc` is an
  advisory with a 500-line budget; the proposed 300-line warning is a separate,
  staged-addition advisory, not a new repository-wide line limit.

## Scope and approval boundaries

The plan leaves `plans/invariants.json` and `.github/workflows` unchanged.
`AGENTS.md` requires explicit owner approval before changing those protected
paths. The owner approved a minimal `scripts/policy.ts` source-scan repair
after PEF-01 probes exposed false-green code scans. It restores extension
matching and scopes stealth checks to executable sources, ignoring comments
and declarative guardrail definitions; additional protected-path changes
require separate approval. No network access or live provider calls are part
of this plan.

PEF-05 resolves the freshness policy for future registry entries: use the
site origin's `robots.txt` for robots posture and its official terms page for
automation terms; do not fetch either source in CI. See the decision below.

## Tasks

| ID     | Task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Method / gate                                       | Status |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------ |
| PEF-01 | Add a behavior-backed negative-probe matrix for every invariant in `plans/invariants.json`; each violating fixture must fail its actual enforcer or protected operation, a valid control must pass, and a new invariant without a probe must fail the matrix. Use temporary fixtures; never mutate production source to simulate a violation.                                                                                                                                                                                           | vertical slice; `tests`, `policy`                   | done   |
| PEF-02 | Spike whether TypeScript AST discovery can enumerate tenant-sensitive exported storage/server/MCP/CLI entry points while distinguishing global and pure helpers. Pre-prototype hypothesis and single uncertainty are recorded below; expected positive/negative fixtures are listed there. Hypothesis: the compiler API can enumerate exported values, aliases, and members; semantic tenant/data categories require an explicit classification manifest. Uncertainty: can a bounded inventory be complete at these package boundaries? | spike-and-resolve; automated fixture probe          | done   |
| PEF-03 | Based on PEF-02, add an offline tenant-scope coverage sensor and focused regressions. Classify data-bearing exports explicitly; require scope/identity contracts and behavior tests. Do not treat a parameter named `ownerId` or a regex hit as proof of tenant filtering. A failed PEF-02 feasibility probe blocks this task pending a revised design.                                                                                                                                                                                 | depends on PEF-02; `tests`, `typecheck`, `feedback` | done   |
| PEF-04 | Add a staged-diff warning for newly added `.ts` files over a configurable threshold (default 300 lines). It must warn without failing the check, handle paths with spaces, and be silent when no qualifying staged addition exists. Register the standalone checker in `scripts/check.ts` and the mirrored sensor registries so the installed pre-commit feedback set runs it; leave `.githooks` unchanged.                                                                                                                             | vertical slice; `tests`, `typecheck`, `feedback`    | done   |
| PEF-05 | Resolve the source of truth, review cadence, and offline behavior for site-access freshness; record the implementation boundary, with no production code in this decision task.                                                                                                                                                                                                                                                                                                                                                         | decision; policy                                    | done   |

## Decision — site-access freshness (PEF-05, 2026-12-11)

- **Sources:** A maintainer records `robotsAccess` from the site's own
  `robots.txt` and `tosAutomated` from its official terms page. Third-party
  aggregators are not authoritative. Unavailable or ambiguous sources do not
  justify a positive permission; record the posture as `unspecified`.
- **Cadence:** Re-review positive access decisions at least every 90 days and
  whenever either source changes. `checkedAt` is the manual review date.
- **Offline behavior:** CI and runtime do not fetch these sources. A future
  local freshness check uses only recorded dates; stale positive decisions
  must not authorize access in strict registry mode. Deny decisions remain
  deny. No current production registry entries exist, so no sensor or runtime
  behavior change is warranted yet.
- **Implementation boundary:** When the first production site-policy entry
  is introduced, add an offline freshness check and regression tests before
  enabling that entry. The current plugin treats any registered, non-denied
  entry as registered in strict mode, so the follow-up must also ensure an
  `unspecified` posture cannot grant access.

### PEF-02 pre-prototype record

- **Hypothesis:** TypeScript Compiler API can enumerate exported runtime values through barrel re-exports and nested class/object members, but cannot infer tenant/data semantics from names or signatures. PEF-03 needs an explicit reviewed classification manifest.
- **Single uncertainty:** Can a bounded AST inventory cover the actual storage/server/MCP/CLI public surface, including re-exports and nested members, without misclassifying helpers or missing data-bearing entry points?
- **Positive fixtures:** direct tenant-bound function export; aliased barrel re-export; tenant-bound class with nested read method; HTTP/MCP/CLI adapters that return tenant data.
- **Negative fixtures:** non-exported helper; pure helper whose name/parameter contains `ownerId`; whole-database operation; exported data-reading callable absent from the classification manifest, which must be flagged as unclassified.

### PEF-04 ordered subtasks

1. Add isolated Git-repository tests for the default and configured thresholds, boundary behavior, warning exit status, `.ts`/new-file filtering, silent empty input, and paths with spaces.
2. Implement the standalone checker using staged-addition metadata; warnings remain successful and the checker emits nothing when no new `.ts` file exceeds its limit.
3. Register the checker in `scripts/check.ts`, `scripts/dev-harness/sensors.ts`, and `do-harness.toml` for the feedback, verification, and release sets; fingerprint its checker script, staged new `.ts` paths/counts, and effective threshold in `stale.ts`; do not change `.githooks`.
4. Run focused tests, typecheck, feedback, and verification gates; record exact results and the upstream numeric task ID.

Upstream task: 10 (`vertical-event-slice`).

## Acceptance

- The invariant matrix covers every current invariant ID with a deterministic
  negative case and a valid control. It fails if an invariant has no probe;
  checking only a path or `enforcedBy` string is insufficient.
- The tenant sensor covers externally reachable data-bearing storage, HTTP,
  MCP, and CLI paths. New unclassified data-bearing exports fail closed;
  explicitly global and pure helpers are listed and tested. Existing
  cross-tenant runtime tests remain the behavioral authority.
- The file-size warning measures staged newly added TypeScript files only,
  warns for counts greater than the configured threshold, exits successfully,
  and is covered at the threshold boundary and with paths containing spaces.
  The pre-commit hook reaches it through the feedback set.
- The staged sensor’s freshness fingerprint tracks its checker script, effective
  threshold, and staged new `.ts` paths/counts. Unstaged files, unrelated staged
  files, and same-count content changes do not invalidate it; relevant path,
  count, or threshold changes do.
- No new network, paid API, or owner-data dependency. No policy invariant,
  workflow, or protected policy file is weakened.
- Each slice records exact commands and results below. Run
  `npm run signals -- verify --set feedback` after each slice and
  `npm run signals -- verify --set verification` before handoff. Run the
  `review-security` skill before merging policy/tenant-scope changes.

## Evidence

### PEF-05 evidence — 2026-12-11

Files: `plans/112-policy-enforcement-254.md`, `plans/README.md`

- Repository search for `sitePolicies`, `checkedAt`, `robotsAccess`, and
  `tosAutomated` found no production registry entries: the plugin manifest
  has `sitePolicies: []`; populated entries occur only in tests.
- `packages/plugins/plugin-policy-siteaccess/src/index.ts` validates only
  the date format for `checkedAt`; it has no age check or network access.
  In strict mode, a matching non-denied registry entry counts as registered,
  even when a posture is `unspecified`.
- Decision: official origin sources, manual 90-day review of positive
  permissions, and no CI/runtime fetching. The later implementation must
  deny stale or unspecified entries in strict mode. No code change now
  because there are no production entries to enforce.
- `npm run policy` -> PASS (6 checks, 0 findings).

Risks/open questions: 90 days is a policy choice; validate it when the first
production registry entry is introduced. The freshness enforcement is not
implemented.

### PEF-01 — done (2026-12-07)

Files changed: `scripts/policy.ts`, `scripts/invariant-guards.ts`,
`scripts/check.ts`, `scripts/eval.ts`,
`scripts/test/invariant-enforcement.test.ts`,
`plans/112-policy-enforcement-254.md`, and `plans/README.md`.

- `npx vitest run scripts/test/invariant-enforcement.test.ts` — PASS (1 file,
  10 tests).
- `npm run check:fast` — PASS (9/9).
- `npm run signals -- verify --set feedback` — PASS (9/9).
- `npm run signals -- verify --set verification` — PASS (12/12: feedback
  sensors, tests, evals, and build).

### PEF-02 evidence — 2026-12-07

Files: `plans/112-policy-enforcement-254.md`; temporary `.spikes/pef-02/`
files removed.

Commands:

- `do-harness task add "PEF-02 tenant AST feasibility" --method spike-and-resolve`
  -> PASS (numeric task ID 5).
- `node node_modules/tsx/dist/cli.mjs .spikes/pef-02/spike.ts` -> PASS
  (12 fixture paths; 150 actual storage/server/MCP/CLI paths; flagged
  `storage.unclassifiedRead`).
- `rm -r .spikes/pef-02 && test ! -e .spikes/pef-02` -> PASS.
- `npm run policy` -> PASS (6 checks, 0 findings).
- `npm run check:fast` -> PASS (9/9); `npm run check` -> PASS (12/12).
- `npm run signals -- verify --set feedback` -> PASS (9/9);
  `npm run signals -- verify --set verification` -> PASS (12/12).
- `do-harness verify --record --only tests --task 5` -> PASS at
  `execute-spike` and `transition-to-slice`;
  `do-harness verify --record --only policy --task 5` -> PASS at `clean-spike`.
- `do-harness task advance 5` (five transitions) and
  `do-harness task done 5` -> PASS (all configured subtasks passed).
- `do-harness verify --record --set verification --task 5` -> initial attempt
  blocked by v0.4.6 (database migration 24; maximum 23). Checked latest
  release v0.8.0 and installed it with
  `RUSTUP_TOOLCHAIN=1.99.0-x86_64-unknown-linux-gnu cargo install do-harness --version 0.8.0 --locked --root ~/.local --force`;
  rerun -> PASS (12/12).
- The default upstream artifact overwrote the first-party schema-1
  `evidence.verification.json`; `npm run signals -- status` -> FAIL
  (malformed). `npm run signals -- verify --set verification` -> PASS
  (12/12), then `npm run signals -- status` -> PASS (green).
- `do-harness verify --record --set verification --task 5 --output /tmp/do-sift-pef-02-upstream-verification.json`
  -> PASS (12/12);
  `do-harness status --set verification --evidence /tmp/do-sift-pef-02-upstream-verification.json`
  -> green/current. An in-repository alternate artifact made status stale
  (`workspace_changed`); the external artifact avoids that collision.
- Recovery traces 2 and 3 recorded in session `pef-02-2026-12-07`, task 5.

Risks/open questions: AST enumeration is syntactic and does not prove
inventory completeness or tenant/data semantics. PEF-03 narrows this risk
with a reviewed manifest and fail-closed checks; runtime isolation remains
the behavior tests' authority.
Status: done.

### PEF-03 — done (2026-12-07)

Files changed: `package.json`, `scripts/check.ts`, `scripts/dev-harness/sensors.ts`,
`scripts/dev-harness/stale.ts`, `scripts/dev-harness/test/sensors.test.ts`,
`scripts/dev-harness/test/stale.test.ts`,
`scripts/dev-harness/test/cli.state.test.ts`,
`scripts/dev-harness/test/harness-config.test.ts`, `scripts/tenant-scope.ts`,
`scripts/tenant-scope-manifest.ts`, `scripts/tenant-scope-check.ts`,
`scripts/test/tenant-scope.test.ts`, `packages/server/test/mcp.test.ts`,
`.agents/skills/dev-signals/SKILL.md`,
`.agents/skills/skill-distiller/SKILL.md`, `AGENTS.md`, `llms.txt`,
and this plan.

- Verification recovery: the full verification `tests` sensor exposed a stale
  `v0.7.0` pin in `harness-config.test.ts` after the current CLI guidance moved
  to v0.8.0. Updated the living references and assertion to v0.8.0 (latest
  checked 2026-12-07).
- `npx vitest run scripts/dev-harness/test/harness-config.test.ts` — PASS (1
  file, 5 tests).

- `npx vitest run scripts/test/tenant-scope.test.ts scripts/dev-harness/test/stale.test.ts scripts/dev-harness/test/cli.state.test.ts scripts/dev-harness/test/sensors.test.ts scripts/dev-harness/test/harness-config.test.ts packages/server/test/mcp.test.ts tests/security/cross-tenant.test.ts tests/security/cross-tenant-scope.test.ts` — PASS (6 files, 57 tests; default config excludes `tests/security/`, covered separately below).
- `npx vitest run --config vitest.unit.config.ts tests/security/cross-tenant.test.ts tests/security/cross-tenant-scope.test.ts` — PASS (2 files, 19 tests).
- `npm run check:fast` — PASS (10/10).
- `npm run signals -- verify --set feedback` — PASS (10/10);
  `npm run signals -- verify --set verification` — PASS (13/13: tests,
  evals, build, and configured checks).
- Upstream task IDs 6 and 7 each passed
  `do-harness verify --record --set verification --task <ID> --output /tmp/do-sift-pef-03-task-<ID>-verification.json`;
  both `do-harness status --set verification --evidence <file>` checks were
  green/current. Each task advanced through five subtasks and was marked done.
  The duplicate PEF-03 task record is retained and both records are complete.
- Initial task registration failed with do-harness v0.4.6 (database migration
  24 exceeds its maximum 23). After upgrading to v0.8.0, registration
  succeeded. Recovery trace 4 recorded in session `pef-03-2026-12-07`, task 6.

Security review: no production route, query, capability, network call, or
secret handling was added. The scanner reads fixed repository TypeScript
inputs; manifest behavior-test paths are checked for repository containment
and existence. The MCP subprocess regression rejects caller-supplied
`ownerId`/`tenantId`, and existing cross-tenant fixtures pass. No findings.
Residual: syntactic inventory and explicit classifications do not prove
semantic completeness or runtime tenant isolation; behavior tests remain
authoritative.

### PEF-04 — done (2026-12-09)

Files changed: `.agents/skills/dev-signals/SKILL.md`, `do-harness.toml`,
`plans/112-policy-enforcement-254.md`, `plans/090-release-control-plane.md`,
`plans/092-eslint-security-rule-parity.md`, `plans/README.md`,
`scripts/check.ts`, `scripts/dev-harness/sensors.ts`,
`scripts/dev-harness/stale.ts`, `scripts/dev-harness/test/cli.state.test.ts`,
`scripts/dev-harness/test/sensors.test.ts`,
`scripts/dev-harness/test/stale.test.ts`,
`scripts/staged-ts-size-check.ts`, `scripts/test/staged-ts-size-check.test.ts`.

- `do-harness version` and the upstream latest-release query -> `0.9.0` and
  `v0.9.0`.
- `npx vitest run scripts/test/staged-ts-size-check.test.ts scripts/dev-harness/test/sensors.test.ts scripts/dev-harness/test/stale.test.ts` -> PASS (3 files, 33 tests).
- PR #264 Codacy initially reported a dynamic environment-key lookup and two unnecessary `stdout ?? ""` fallbacks; switched to a literal `process.env.DO_SIFT_MAX_NEW_TS_LINES` access and direct `stdout` handling.
- `npm run check:fast` -> initial Prettier-only failure in `stale.ts` and `stale.test.ts`; after formatting and again after the Codacy fixes, PASS (11/11).
- `npm run verify` -> PASS (`check` 14/14; coverage 16 files, 124 tests;
  statements 86.44%, branches 80.14%, functions 86.87%, lines 88.37%).
- `npm run signals -- verify --set feedback` -> PASS (11/11);
  `npm run signals -- verify --set verification` -> PASS (14/14).
- Distilled the missed non-file dependencies into `dev-signals`: staged Git-index metadata and environment thresholds belong in sensor fingerprints and freshness tests.
- `do-harness task add "PEF-04 staged TypeScript size advisory" --method vertical-event-slice` -> task 10.
- `do-harness verify --record --only tests --task 10 --output /tmp/do-sift-pef-04-task-10-tests.json` and `do-harness verify --record --only tests --task 10 --output /tmp/do-sift-pef-04-task-10-implement-tests.json` -> PASS (both); task advanced after each gate.
- `do-harness verify --record --only evals --task 10 --output /tmp/do-sift-pef-04-task-10-evals.json` -> PASS; `do-harness verify --record --only skills --task 10 --output /tmp/do-sift-pef-04-task-10-skills.json` -> PASS.
- `do-harness task advance 10` after the `--only skills` run was rejected because `distill-learning` still required a current skills beat. The full verification set below passed; `do-harness task advance 10` and `do-harness task done 10` then passed.
- `do-harness verify --record --set verification --task 10 --output /tmp/do-sift-pef-04-task-10-verification.json` -> PASS (14 sensors).
- `do-harness status --set verification --evidence /tmp/do-sift-pef-04-task-10-verification.json` -> stale (`inputs_changed_or_unknown`); rerunning verification to `/tmp/do-sift-pef-04-task-10-verification-fresh.json` -> PASS, with matching `do-harness status --set verification --evidence /tmp/do-sift-pef-04-task-10-verification-fresh.json` -> green/current. Recovery traces 6–8 recorded in session `pef-04-2026-12-09`; one intervening run was invalidated by a documentation edit (`inputs_changed_during_run`).

- Fresh PR #264 readiness check: `gh pr view 264` reported OPEN/CLEAN and all 13
  status checks SUCCESS, including `verify-gate`, Codacy, CodeQL, cross-platform
  checks, analytics, and container smoke.
- `title=$(gh pr view 264 --json title --jq .title) && gh pr merge 264 --repo d-oit/do-sift --squash --subject "$title"` -> PASS; merged 2026-12-09 10:13:18Z. Head `3233d32d898eae791ab57c881270725a991aaeb0`; squash merge commit `af7760d6b00b1f236dbbf64aac06ee1cd7df849e`.

Risks/open questions: the warning remains advisory and covers only staged new
`.ts` files; it does not prevent growth in existing files. The site-access
sensor remains deferred pending production registry entries; see PEF-05.

## Risks / open questions

- AST enumeration resolves aliases and nested members in the tested sample,
  but does not prove inventory completeness or tenant/data semantics. PEF-03
  makes uncovered exports, HTTP/MCP routes, and CLI commands fail closed
  against a reviewed manifest; runtime isolation remains the behavior tests'
  authority.
- The 300-line warning is intentionally advisory and only sees staged new
  files. It does not replace `do-harness loc` or prevent large changes to
  existing files.
- First-party `npm run signals` and upstream `do-harness` use incompatible
  `evidence.verification.json` formats. Keep upstream output outside
  `.do-harness` with `--output`, then pass it to `do-harness status --evidence`;
  the default path overwrites the local receipt.
- Site-access freshness enforcement is deferred until a production registry
  exists. PEF-05 records the source, 90-day review, and offline behavior.
