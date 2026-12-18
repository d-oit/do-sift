# plans/ — decision records, task plans, invariants

This folder is the project's memory. Agents and humans update it together.
The readable outcome of these records lives under [`docs/`](../docs/README.md);
see the [architecture index](../docs/architecture/README.md) and the
[decision records](../docs/decisions/README.md) for the short versions.

## Layout

- `0NN-*.md` — numbered milestone plans with task tables (one row per task ID)
- [`../docs/plan-status.md`](../docs/plan-status.md) — generated index of every
  plan and its declared status (`npm run plan:status` to regenerate;
  `--check` verifies). The verification suite fails when it is stale.
- `methods.json` — do-harness task-method catalog; subtask gates reference
  this repository's configured sensor names
- `invariants.json` — machine-checked invariants; each maps to an enforcing
  test or script (CI fails if an invariant has no enforcing check)
- [`risks.md`](risks.md) — living risk register with owners and status
- [`sources.md`](sources.md) — dated records of commercial limits, quotas, and terms
  (Turso tiers, search/model providers). Every provider activation gate
  requires a fresh entry here.
- [`adr/`](adr/) — architecture decision records (immutable once accepted)
- `templates/task.md` — task record format

## Current queue

- `110-changelog-closeout-102-109.md` — CHG-01 done (2026-12-18): `CHANGELOG.md` entries for merged plans 102–109 (collections paging, docs discoverability, Node 26 floor + TS 7 alias, eval:live fail-fast, release verification retry, retrieval regression gate + hit-mapping fixes, skill description fix); docs only.
- `109-retrieval-eval-unmapped-hits.md` — RUV-01 done (2026-12-17): map hits by unique passage ID so duplicate corpus text cannot collide, record per-query `unmappedHits` in measurements/evidence and baseline v4, with tests.
- `108-retrieval-compare-hit-mapping-292.md` — RHM-01 done (2026-12-17, PR #292 follow-up): count distinct matching evidence IDs in recall and keep original hit ranks when an excerpt is unmapped.
- `107-retrieval-regression-gate-287.md` — RGR-01 done (2026-12-16, issue #287): per-query bm25/hybrid regression gate, dataset/evaluator identity digests, required-case policy, paraphrase grouping, baseline v3 migration, read-only candidate command, and machine-readable `retrieval-evidence` output.
- `106-release-verification-retry-290.md` — RVR-01 done (2026-12-16, issue #290): verify-release serializes runs per repository and tag without cancelling active runs; retry receipt ordering tests and runbook retry notes added.
- `105-eval-live-fail-fast-221.md` — ELF-01 done (2026-12-16, issue #221): `eval:live` stops at the first authentication or provider error and writes no artifact when calls fail; offline tests cover the stop and no-file behavior.
- `104-typescript7-node26-250.md` — TS7-01, TYPES-01, TYPES-02 done (issue #250): TS 7 runs as the compiler binary through a `typescript7` alias (typecheck 0.2 s) while `typescript` stays 6.x for `typescript-eslint` and the compiler-API scripts; `@types/node` 26 adopted with the Node 26 floor (ADR 0016).
- `103-docs-discoverability-255.md` — DISC-01…05 done (2026-12-15, issue #255): verified local run path, MCP host configuration, repaired routes table, plan 101 status flip.
- `102-collections-paging-270.md` — COLL-01 done (2026-12-14, issue #270): cursor-paged collection index with archived browsing end to end; storage, route, console, and real-Chromium coverage green.
- `101-research-diff-271.md` — RDIFF-01 done (2026-12-14, issue #271): offline `research diff` grouping by canonical URL and distinct hash sets with unknown/incomplete-run honesty rules; content hash exposed in `research show`.
- `100-exact-cache-key-266.md` — CACHE-01 done (2026-12-14, issue #266): ordered evidence fingerprints, output cap, and model identity in the exact-cache key (v2); hit-path citation confirmation; answer, kernel, eval, and security suites green.
- `099-check-timing-reliability.md` — SIG-01 done (2026-12-14): check durations use monotonic timing; invariant-probe outer budget is 60 seconds with child-process limits unchanged; feedback, full check, and upstream verification passed.
- `098-job-lease-ack-safety-269.md` — JOB-01 done (2026-12-13, issue #269): dead-letter capped expired jobs, require attempt-scoped active-lease acknowledgements, document the breaking API; focused tests, feedback, task-scoped verification, and full check passed.
- `097-cli-timestamp-validation-268.md` — CLI-01 done (2026-12-13, issue #268): strict dates and offsets, UTC normalization, instant-aware research filters, safe retention validation; focused tests and feedback/verification passed.
- `096-sensor-duration-and-format-closeout.md` — DUR-01 done (2026-12-13): switched sensor timing to a monotonic clock, fixed the format strike and stale version test; first-party and task-scoped upstream feedback/verification passed.
- `095-agent-skill-workflow.md` — AGD-01 done (2026-12-13): mandatory matching skills and rolling do-harness release guidance; first-party and task-scoped upstream gates passed.
- `094-rendered-prompt-budget-267.md` — BUD-01 done (2026-12-13): rendered-input token budget enforced; prior format and verification blockers cleared, full gates pass.

- `093-skill-catalog-253.md` — done (2026-12-09, issue #253): advisory large-file guidance in `implement-slice`, expanded dependency triage in `dependency-freshness`; skill validation and contributor discovery were already present.

- `092-eslint-security-rule-parity.md` — done (2026-12-08, PR #263 merged as a4c4a9e): local ESLint applies Codacy’s filesystem-path security rule only to the release asset verifier and policy scanner; the policy walker skips symlinks.

- `090-release-control-plane.md` — done (2026-12-08, PR #263 merged as a4c4a9e): exact-green-main automation, bot-owned PR reconciliation, idempotent candidate validation and release receipts; no tag or publication writes.
- `089-policy-enforcement-254.md` — PEF-01–04 done (2026-12-09, issue #254, PR #264 squash-merged as af7760d); PEF-05 records first-party site-policy sources, 90-day manual review of positive entries, and offline-only freshness enforcement when a production registry exists.
- `088-macos-ci-runner-demand.md` — done (2026-12-02, PR #244 merged as 2672c42): combined macOS fast verification and analytics coverage on one required runner; both suites and `verify-gate` strictness preserved, duplicate macOS runner request removed.
- `087-do-harness-release-logic.md` — adoption done (2026-12-02, PR #241 merged as 4fcf3da + #242 closeout as 78dc478); HARN-06 maintenance done (2026-12-11): installed do-harness v0.11.0 and reclaimed 6.8 GB from npm cache.
- `086-open-work-closeout.md` — done (2026-12-02 sweep, PR #240): 1 open GitHub issue (#221, owner-gated live re-measure, no agent action); plans 059–071 + 075 status lines flipped to done with merge refs (code already on main, docs-only); rebased over #238 (#224–#230 slices).
- `085-mcp-2026-07-28-era-228.md` — done (2026-11-30, issue #228, PR #238 merged as 0a7ee19): ADR 0013 defers serving the MCP 2026-07-28 revision with a dated revisit (2027-06-30) and a dual-era landing shape; `docs/mcp-protocol-audit.md` now records implemented vs current upstream revision; `prepare-release` carries the spec-era staleness item.
- `084-ci-evidence-artifacts-230.md` — done (2026-11-30, issue #230, PR #238 merged as 0a7ee19): `ci.yml` records verification-set receipts and uploads run evidence (verify log + `.do-harness/`, `if: always()`) plus a coverage summary on main pushes (`json-summary` reporter added); `release.yml`'s candidate artifact is now the full evidence bundle (candidate, image digest, SBOM, container scan report, coverage, release receipts); `feature_request.md` template added.
- `083-merge-group-227.md` — done (2026-11-30, issue #227, PR #238 merged as 0a7ee19): `ci.yml` gains a `merge_group` trigger so `verify-gate` reports on merge-queue branches; `docs/github-hardening.md` records the queue decision and the owner settings step.
- `082-container-image-scan-225.md` — done (2026-11-30, issue #225, PR #238 merged as 0a7ee19): new weekly/on-demand `container-scan` workflow (trivy, full-SHA pin, fixable HIGH/CRITICAL gate), expiring `policies/container-exceptions.trivyignore`, scan wired into `release.yml`'s candidate evidence, `docs/supply-chain.md` updated.
- `081-tokenless-npm-publish-226.md` — done (2026-11-30, issue #226, PR #238 merged as 0a7ee19): ADR 0012 + `docs/decisions/0015` record tokenless npm publishing (OIDC trusted publishing, `npm publish --provenance`, post-publish verification receipt, no token fallback); ritual written into `docs/release.md`.
- `080-node-runtime-review-229.md` — done (2026-11-30, issue #229, PR #238 merged as 0a7ee19): Volta pin refreshed to 24.22.3 (2026-11-11 security release); ADR 0011 review appends the runtime decision (floor stays 24, deploy rides 26); Dockerfile base → `node:26-slim`; CI check matrix `[26, 24]`; `docs/upgrading.md` support table updated.
- `079-security-policy-224.md` — done (2026-11-29, issue #224, PR #231 merged as 08fb1c9): adds `SECURITY.md` (supported versions, private reporting via GitHub Private Vulnerability Reporting, scope mirroring the enforced gates) and links it from README, CONTRIBUTING, and the docs hub; enabling private reporting is the owner action.
- `078-failure-summaries-222.md` — done (2026-11-29, issue #222, PRs #232/#233, probe #234): the plan-075 classifier is now wired into the CI `check` job — the verify step captures its log and an `if: failure()` step appends an advisory, redacted, category-labeled summary (`scripts/ci-summary.ts`) to the job summary; contract test relaxed to substring matching for the wrapped verify command.

- `077-required-checks-182.md` — done (2026-11-29, issue #182, PR #218): aggregate `verify-gate` status context needing every deterministic CI job, machine-checked by `scripts/ci-contract.ts` (+ 13 tests), shipped in one PR with plan 076; the `main` ruleset now requires `verify-gate` and blocks force-pushes, verified by API read-back, a blocked-merge probe (PR #219 refused), and the closeout PR's own clean merge.
- `076-verify-parity-180.md` — done (2026-11-29, issue #180, PR #218): CI invokes the canonical `verify`/`verify:fast` entry points directly instead of re-spelling their stages; contract pinned by `scripts/test/ci-contract.test.ts`.
- `075-ci-failure-triage.md` — done (2026-11-27, issues #181/#183): advisory six-category failure classifier (`scripts/ci-diagnostics.ts`), triage policy doc, and an install-parity regression guard in the `deps` sensor so a Docker stage can no longer run `npm ci` without `.npmrc` (the PR #179 onnxruntime failure class). Workflow-level failure summaries landed in plan 078 (advisory `check`-job summary step).
- `057-duckdb-benchmark-closeout.md` — done (2026-11-23, issue #154): multi-size (10k/100k/250k/500k, 1M OOM recorded) baseline + DuckDB/Parquet measurements with p50/p95, storage size, and env metadata; per-workload benefit report; plan 046's adopt decision and plan 052's Parquet defer restated.
- `046-analytics-benchmark.md` — decided (2026-11-17, issue #154): DuckDB adopted for optional offline analytics after a measured 11.7× query win and 0.16× RSS at 100k rows with identical results. `packages/analytics` is isolated from the request path.
- `052-parquet-promotion-decision.md` — decided defer (2026-11-21, #155): JSON interchange stays the snapshot format; no Parquet consumer or measured size/latency need exists. Promotion gate recorded for revisit.
- `053-dep-review-round-2.md` — review done (2026-11-21): `npm audit` 0 vulnerabilities, all direct deps at wanted; six newer `latest`s outside pinned ranges all deferred with reasons (no upgrades, no lockfile churn).
- `054-playwright-patch.md` — done (2026-11-21, #189): Playwright 1.65.0 → 1.65.1 lockfile refresh with the honest BRW-04 e2e as gate (real chromium, unskipped, 3 passed).
- `055-dep-review-round-3.md` — review done (2026-11-22): `npm audit` 0 vulnerabilities, all direct deps at wanted; five newer `latest`s outside pinned ranges all deferred with reasons (no upgrades, no lockfile churn).
- `056-verify-command.md` — done (2026-11-22, #193): documented `verify:fast` / `verify` entry points reusing existing scripts (issue #180 slice 1); no workflow edits.
- `045-open-issues-153-173.md` — done (2026-11-19, #178); one honest slice per open issue, with native/UI follow-ups named rather than claimed. See the task table for each issue's status and evidence.
- `047-console-analytics-followups.md` — done (2026-11-19, #178); isolated analytics package, report-export route, and a real-browser console smoke test.
- `048-report-and-analytics-followups.md` — done (2026-11-19, #178); analytics CLI, stored-answer reports with citations, and collection reports built from snapshotted evidence metadata.
- `049-report-followups.md` — done (2026-11-19); metadata backfill for legacy collection references, offline stored-answer and collection report CLI, collection identity, bounded export attachments with visible totals and cursor-paged detail items, artifact checksums with optional sidecars, verification, manifest generation and validation with custom paths, and console stored-answer export (PR #179).
- `051-minimatch-override-removal.md` — done (2026-11-19, #185); refreshed `eslint`/`typescript-eslint` to the minors declaring `minimatch ^11` and dropped the temporary `overrides` entry (R-20 closed, `npm audit` clean).
- `044-dependency-review-2026-11.md` — review done (2026-11-09); every row is implemented except DRV-06. DRV-02 (Node 24 floor) is #143; DRV-04/05/07 (vitest pin, Playwright 1.65.0, honest BRW-04 e2e, `deps` gate sensor) are #145; DRV-01 (minimatch) is `043-minimatch-ghsa-g3hv.md` (#142). DRV-03 moves `typescript` to `~6.0.3` after #149 declares `types: ["node"]`: TS 6 no longer auto-includes `@types/*`, which broke the per-package build (111 errors) while the root typecheck stayed green. TS 7 is deferred: typescript-eslint will not widen its peer range, and its 7.1 backend is canary-only. DRV-06 stays blocked upstream.
- `043-minimatch-ghsa-g3hv.md` — done (2026-11-09); fixes Dependabot alert #18 (`minimatch` GHSA-g3hv-75wg-m249) with an `overrides` entry to `^11.0.5`, since no `eslint`/`typescript-eslint` release accepts 11 yet; lint file set unchanged; removal tracked as R-20.
- `042-guardrails-docs-closeout.md` — done (2026-11-09); docs closeout for plans 039–041: CHANGELOG entry for the Rego export and sync gate, the missing plan 039 index row, and `guardrails` in the `check:fast` comment lines.
- `041-guardrails-sync-hardening.md` — done (2026-11-09, PR #140 squash-merged as 33f50b8); the guardrails sync gate parses the Rego data sets and compares them with `guardrails.json` in both directions (pure `scripts/guardrails/sync.ts`, 13 tests). Verification set green in clean clones on Windows (base and changed) and the feedback set green on WSL2.
- `040-guardrails-sensor-registration.md` — done (2026-11-09, PR #140 squash-merged as 33f50b8); the `guardrails` Rego sync gate from plan 039 is registered as a dev-signal sensor in `scripts/dev-harness/sensors.ts` and `do-harness.toml`, with a parity test pinning every `scripts/check.ts` step to a sensor; verified on Windows and WSL2.
- `039-rego-guardrails-export.md` — done (2026-11-08, PR #138, issue #124); `policies/guardrails.rego` ships as an OPA-readable mirror of `guardrails.json` (ADR 0011) with the `scripts/guardrails-check.ts` sync gate in `npm run check:fast`; execution stays in the TypeScript evaluator.
- `038-owner-gated-integrations.md` — done (2026-11-03, issue #123); Marginalia key management (secret NAME → keyed `api2`, keyless default, fail-closed), the answer path composed through the model router so paid/pricing/ceiling are enforced at composition, an append-only `synthesis_calls` audit table (migration 0013), `npm run eval:e2e` (hermetic `--fixture` + self-refusing live mode), the owner-approved nightly live workflow, and `minMeanQuality: 0.95`. Two rows stay owner-gated by design: a Marginalia api2 key (programme closed 2026-09-21) and any live paid spend (AGENTS.md approval boundary).
- `037-python-interop-mcp-spike.md` — done (2026-11-03, issue #122); the engine exposes research/answer/evidence over MCP on stdio (`packages/server/src/mcp.ts`, `apps/mcp/src/index.ts`) so a Python process can drive the tool surface with no Python in the engine; the sidecar path was spiked and deferred (ADR 0010), and the throwaway spike artifacts were deleted under INV-001.
- `036-dev-docs-and-link-gate.md` — done (2026-11-03, issue #121); `docs/README.md` hub, architecture index, contributor guide, and ADR index, plus a `links` sensor checking relative links and heading anchors across the repo (INV-009) wired into `npm run check`, the dev-signal harness, and `do-harness.toml`.
- `035-tenant-scoping-closeout.md` — done (2026-11-03, issue #120); every remaining storage entry point that could cross a tenant boundary (search, embedding/hybrid retrieval, backfills, dimension probe) takes owner + tenant, the CLI gained `--tenant` on all data commands, `retention prune` is tenant-aware, and `tests/security/cross-tenant-scope.test.ts` pins it (INV-008).
- `034-degradation-trend-deltas.md` — done (2026-11-02, DEG-07); the trend table highlights rows whose reason buckets moved and lists the per-bucket delta. Renumbered from 024 on 2026-11-03 so it no longer shares a number with `024-multi-tenant-auth.md`, which the code cites as "plan 024"; the task ID is unchanged.
- `024-multi-tenant-auth.md` — done (2026-11-03, issue #120); pluggable `AuthProvider` contract, OIDC reference plugin with tenant-claim mapping, tenant-scoped storage (migration 0011 + query layer + schema triggers), per-tenant/per-user capability grants, the cross-tenant leakage suite, and the owner-allowlist fallback preserved. MT-07/MT-08 added membership enforcement in the grant path (`tenant_members` → `Kernel.authorizeForPrincipal`) and per-principal runtime resolution, so one `apps/server` process can serve a configured tenant set with `DO_SIFT_TENANTS`; MT-10 adds an owner-readable membership change log and MT-11 its retention and pruning path; MT-12 makes the recorded role policy, so a `viewer` cannot research (`POST /api/research` and `/api/answer` answer `403` before a runtime or budget is touched) while MT-13 gives that role something to read through `GET /api/evidence` and `/api/answers`, scoped to the caller's own corpus. Owner ids remain global and reads stay owner-scoped (documented limits).
- `033-pr-issue-link.md` — done (2026-11-03); the branch now carries a `Closes #127` commit and a changelog entry for the degradation-honesty contract, so merging the PR links the work to its issue without editing GitHub metadata.
- `032-merge-main-guardrails.md` — done (2026-11-03); merged `main` (#130 guardrails, #131 suite) into the #127 branch keeping both sides, dropped four duplicate degradation plans in favour of main's 019–023 numbering, and renumbered the reason-coverage plan to 031.
- `031-degradation-reason-coverage.md` — done (2026-11-02); failing suite runs name the reason bucket that went missing, and the trend counts emitted receipts. Renumbered from 023 when main's canonical 019–023 numbering was kept in the #130/#131 merge.
- `030-evidence-storage-failure.md` — done (2026-11-02); the degradation suite covers a rejected evidence write (research stores nothing, answer says it has no evidence) beside the answer-write failure, so both issue #127 storage modes are exercised.
- `029-coverage-recovery-receipts.md` — done (2026-11-02); the growing-coverage note also requires the bucket's receipt total to rise, so a wider share of a smaller recent window with fewer receipts is not read as a recovery.
- `028-coverage-recovery-note.md` — done (2026-11-02); the coverage note reports buckets whose share of runs grew across the recency-weighted split as well as those that shrank, so a recovered receipt is visible.
- `027-coverage-recency-weights.md` — done (2026-11-02); the shrinking-coverage warning picks its window from a 0.9-per-run recency decay instead of splitting the history in half, so the newest runs decide.
- `026-degradation-coverage-shrink.md` — done (2026-11-02); the panel warns when a reason bucket's share of runs falls between the earlier and newer halves of the history.
- `025-degradation-lifetime-totals.md` — done (2026-11-02); the trend table sums each reason bucket across recorded runs and shows per-bucket run coverage.
- `023-degradation-history.md` — done (2026-11-02); records each degradation-suite run so the dashboard can trend reason counts instead of one snapshot.
- `022-degradation-dashboard.md` — done (2026-11-02); surfaces the suite's score and expected degradation reasons in the evals dashboard.
- `021-degradation-behavior.md` — done (2026-11-02); evidence-only model fallback, per-claim unresolved citations, and `degradationReason` receipts (issue #127 follow-ups).
- `020-degradation-honesty-suite.md` — done (2026-11-02); issue #127 failure-mode suite with a machine-computed degradation-honesty score enforced by `npm run check`.
- `019-guardrails-policy-as-code.md` — done (2026-11-02, issue #124); the ethical guardrails are now a standalone declarative policy document (`packages/contracts/src/guardrails.json`) evaluated by a typed engine the kernel injects and both harnesses consult per action, with an integrity floor that refuses weakening and tests in `npm run check`. OPA parity is documented, not adopted (Node-only, hermetic pipeline).
- `013-ans-evidence-hardening.md` — done (2026-10-13, ANS-10 → ANS-13); live-model steering re-measure stays owner-gated.
- `014-production-usage.md` — done (OPS-07 through OPS-10); public-domain TLS and public-IP 403 smoke remain owner-side evidence.
- `015-workflow-compaction.md` — done; DHC-06 closed as resolved upstream (v0.2.1, see plan 017 DHC-10).
- `017-harness-v021-template-review.md` — done; follow-ups closed: DHC-11 done, TPL-02 done (2026-10-22 hand-maintained `.agents/SKILLS.md`), DHC-12 superseded (WSL absent, Windows install ahead); TPL-01 agent portion done 2026-10-27 (CODEOWNERS covers every documented sensitive path), ruleset review requirement stays owner; living docs now pin do-harness v0.3.5.
- `018-open-work-closeout.md` — done (2026-10-27); audited all plan rows + the issue tracker (0 open issues), adopted `do-harness loc` with v0.3.5, closed TPL-01's in-repo portion (a stale `@doswa` handle had made CODEOWNERS inert), added the `governance` sensor enforcing guide↔CODEOWNERS coverage, reconciled stale records, and split every file at or above do-harness's decomposition threshold (CLS-06: 13 files, largest 1232 → largest 401 lines) so `do-harness loc` is clean. Owner-gated rows re-verified, not started.
- `016-ci-codeql-remediation.md` — closed. The in-repo _advanced_ CodeQL strategy (CI-01, CI-02, CI-03) was superseded: `codeql.yml` and `security.yml` are both deleted (PRs #44, #46) and CodeQL **default setup** is enabled weekly as the repository's only scanning configuration, which cleared the `code_scanning` ruleset gate. `actions/checkout` and `actions/upload-artifact` are now pinned to v7.0.1 (#47, #48); `main` is green and no pull requests are open. The CI-01/02/03 rows and the merge-gate and `Actions: write` sections are historical — read the plan's "Closing outcome" for the current invariants before acting on them.

Older milestone plans remain as historical evidence. Their detailed task
records and stable IDs are retained; use this queue rather than stale
"next suggested task" notes to choose new work.

## Task lifecycle

`proposed` → `ready` → `in-progress` → `done` (or `blocked`).

A task moves to `done` only when its acceptance evidence is recorded in the
plan file: commands, outputs, and remaining risks. "Tests pass" without a
command record is not evidence.

## Rules

1. Plans are append-friendly: prefer new ADRs over editing accepted ones.
2. Every invariant must have an enforcing check; `scripts/policy.ts`
   validates this mapping.
3. Commercial facts (prices, quotas, terms) expire — record the checked date.
4. Task IDs are stable forever; never reuse or renumber them.
