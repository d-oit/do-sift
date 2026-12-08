# Plan 089 — Policy enforcement hardening (issue #254)

Status: in-progress. Owner: maintainer.

## Context

Issue #254 combines three independently verifiable improvements: behavioral
proof that invariant enforcers reject violations, stronger tenant-scope
coverage, and an advisory for oversized new TypeScript files. The optional
site-access freshness sensor is excluded from this plan; it would add a
network-dependent check without an agreed authoritative source or refresh
cadence.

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

The site-access freshness idea remains out of scope until an authoritative
source, review cadence, and offline behavior are agreed. Do not fetch
`robots.txt` or terms pages from a CI sensor.

## Tasks

| ID     | Task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Method / gate                                       | Status   |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | -------- |
| PEF-01 | Add a behavior-backed negative-probe matrix for every invariant in `plans/invariants.json`; each violating fixture must fail its actual enforcer or protected operation, a valid control must pass, and a new invariant without a probe must fail the matrix. Use temporary fixtures; never mutate production source to simulate a violation.                                                                                                                                                                                           | vertical slice; `tests`, `policy`                   | done     |
| PEF-02 | Spike whether TypeScript AST discovery can enumerate tenant-sensitive exported storage/server/MCP/CLI entry points while distinguishing global and pure helpers. Pre-prototype hypothesis and single uncertainty are recorded below; expected positive/negative fixtures are listed there. Hypothesis: the compiler API can enumerate exported values, aliases, and members; semantic tenant/data categories require an explicit classification manifest. Uncertainty: can a bounded inventory be complete at these package boundaries? | spike-and-resolve; automated fixture probe          | done     |
| PEF-03 | Based on PEF-02, add an offline tenant-scope coverage sensor and focused regressions. Classify data-bearing exports explicitly; require scope/identity contracts and behavior tests. Do not treat a parameter named `ownerId` or a regex hit as proof of tenant filtering. A failed PEF-02 feasibility probe blocks this task pending a revised design.                                                                                                                                                                                 | depends on PEF-02; `tests`, `typecheck`, `feedback` | done     |
| PEF-04 | Add a staged-diff warning for newly added `.ts` files over a configurable threshold (default 300 lines). It must warn without failing the check, handle paths with spaces, and be silent when no qualifying staged addition exists. Register the standalone checker in `scripts/check.ts` and the mirrored sensor registries so the installed pre-commit feedback set runs it; leave `.githooks` unchanged.                                                                                                                             | vertical slice; `tests`, `typecheck`, `feedback`    | proposed |

### PEF-02 pre-prototype record

- **Hypothesis:** TypeScript Compiler API can enumerate exported runtime values through barrel re-exports and nested class/object members, but cannot infer tenant/data semantics from names or signatures. PEF-03 needs an explicit reviewed classification manifest.
- **Single uncertainty:** Can a bounded AST inventory cover the actual storage/server/MCP/CLI public surface, including re-exports and nested members, without misclassifying helpers or missing data-bearing entry points?
- **Positive fixtures:** direct tenant-bound function export; aliased barrel re-export; tenant-bound class with nested read method; HTTP/MCP/CLI adapters that return tenant data.
- **Negative fixtures:** non-exported helper; pure helper whose name/parameter contains `ownerId`; whole-database operation; exported data-reading callable absent from the classification manifest, which must be flagged as unclassified.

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
- No new network, paid API, or owner-data dependency. No policy invariant,
  workflow, or protected policy file is weakened.
- Each slice records exact commands and results below. Run
  `npm run signals -- verify --set feedback` after each slice and
  `npm run signals -- verify --set verification` before handoff. Run the
  `review-security` skill before merging policy/tenant-scope changes.

## Evidence

### PEF-01 — done (2026-12-07)

Files changed: `scripts/policy.ts`, `scripts/invariant-guards.ts`,
`scripts/check.ts`, `scripts/eval.ts`,
`scripts/test/invariant-enforcement.test.ts`,
`plans/089-policy-enforcement-254.md`, and `plans/README.md`.

- `npx vitest run scripts/test/invariant-enforcement.test.ts` — PASS (1 file,
  10 tests).
- `npm run check:fast` — PASS (9/9).
- `npm run signals -- verify --set feedback` — PASS (9/9).
- `npm run signals -- verify --set verification` — PASS (12/12: feedback
  sensors, tests, evals, and build).

### PEF-02 evidence — 2026-12-07

Files: `plans/089-policy-enforcement-254.md`; temporary `.spikes/pef-02/`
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
- Site-access list freshness is deferred because an external source would
  make an otherwise hermetic policy gate network-dependent.
