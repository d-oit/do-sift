# Plan 077 — Required checks: aggregate verify-gate + audit (#182)

Status: done (2026-11-29). Owner: maintainer.

The `main` ruleset required exactly one status context, `check (linux,
node 24)` — one matrix leg of one job. Any of the other deterministic
gates (node 26, analytics on four OS/Node combinations, the Windows
build, the macOS fast gate, the container build+smoke) could fail while
the branch stayed mergeable. This slice connects the complete
deterministic gate set to the merge policy the way issue #182 asks:
one stable aggregate check name, a machine-checked audit, and documented
settings with a verified apply.

## Task IDs

| ID    | Task                                                                                                                                                                                                                                                                             | Status |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| RC-01 | ci.yml aggregate `verify-gate` job: needs every deterministic job, runs with `if: always()`, asserts each need's result is `success` so a skipped/conditional job can never produce a green gate                                                                                 | done   |
| RC-02 | `scripts/ci-contract.ts`: pure parser + invariants (gate exists and is named `verify-gate`; `needs` equals the deterministic set exactly; every needed job exists; `if: always()`), CLI form exits 1 with a report; unit + real-file tests in `scripts/test/ci-contract.test.ts` | done   |
| RC-03 | `docs/github-hardening.md`: required-check inventory, merge-queue decision (not enabled → `merge_group` intentionally absent), bypass actors, two-sided audit procedure                                                                                                          | done   |
| RC-04 | Ruleset update (owner action, session-goal authorization): required checks → `verify-gate`; add `non_fast_forward`; read back via API                                                                                                                                            | done   |
| RC-05 | Controlled verification: a PR with an intentionally failing deterministic check cannot merge; a clean PR passes and merges                                                                                                                                                       | done   |

## Decision notes

- **Aggregate gate over individual matrix contexts.** Matrix contexts
  (`check (linux, node 24)`) break silently when the matrix or job names
  change — the stale-required-check failure mode the issue names. The
  aggregate's `needs` list is the single place a new deterministic job must
  be added, and RC-02 makes forgetting that a failing test instead of a
  silent protection gap.
- **No silent skips.** The gate runs `if: always()` and checks every need's
  result for `success`; `skipped` fails the gate. A conditional job that
  stops running therefore blocks merges instead of green-lighting them.
- **Merge queue intentionally not enabled.** With one sustained author and
  small PRs, the queue's re-validation cost buys little; `merge_group`
  triggers are absent by decision, recorded in the docs. Revisit when
  concurrent PR inflow makes main break between check and merge.
- **Transition order.** The gate must exist on `main` (this PR) before the
  ruleset starts requiring it (RC-04); otherwise no PR could ever satisfy
  the new required check.
- **Non-required workflows stay non-required.** `nightly-live` (paid, live
  providers), `dependency-scan` (advisory triage), `scorecard`, `sbom`,
  `release` never gate routine merges — merges must not depend on
  third-party service uptime.
- **Blocking security checks** come from the existing ruleset rules
  (`code_quality` on Codacy errors, `code_scanning` on CodeQL), which the
  settings-side audit re-verifies.

## Evidence

- `npx vitest run scripts/test/ci-contract.test.ts` — red before RC-01/02
  (no gate job), 13/13 green after (including the review-added missing-name
  case).
- `npm run check:fast` — PASS (9/9). `npm run signals -- verify --set
feedback` — verdict green.
- `do-harness verify --record --set verification --task 2` — 12/12 sensors
  PASS, exit 0 (task-scoped receipt in `.do-harness/agent_state.db`).
- RC-04 (2026-11-29): ruleset 23702255 updated via
  `PUT /repos/d-oit/do-sift/rulesets/23702255` and read back:
  enforcement active; rules deletion, non_fast_forward, pull_request,
  code_quality (Codacy errors), code_scanning (CodeQL);
  required_status_checks = [`verify-gate`] with the strict
  up-to-branches policy; bypass = repo admin role, pull_request mode.
- RC-05 failing half: PR #219 (intentional typecheck failure) — `check`
  failed, `verify-gate` failed, `mergeStateStatus: BLOCKED`, and the
  merge API refused ("the base branch policy prohibits the merge");
  closed unmerged, branch deleted.
- RC-05 clean half: this plan's own closeout PR merges only with a green
  `verify-gate` under the updated ruleset — the merge is the evidence.
