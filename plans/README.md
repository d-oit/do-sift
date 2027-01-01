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

The generated [plan status index](../docs/plan-status.md) lists every plan and
its status; it replaces the old full hand-maintained list here. This section
keeps only open items and recent closeouts. Older plans stay in place as
historical evidence.

**Open / owner-gated**

- `125-plugin-process-isolation.md` — in-progress; R-04 gate: process-isolated plugin host (`@do-sift/isolation`), brokered capabilities, hostile fixtures, ADR 0017.
- `012-typesafe-optional-plugin.md` — proposed; owner-gated on a TypeSafe key, a dated `sources.md` entry, and a billing/retention decision.
- `005-007-brw-cmp-later.md` — BRW/CMP implemented; BRW-05 caveat and later work tracked separately.
- Owner-gated residuals: live-model QUAL re-measure (#221; plans 013 and 105), public-IP 403 and public TLS on `/healthz` (plan 014 OPS-10), and the full TS 7 dependency bump (plan 104 TS7-01, blocked upstream on `typescript-eslint` TS 7 support and a stable TS 7.1 API).

**Recent closeouts (2026-12)**

- `138-scrim-browser-driver.md` — SCRIM-02 done (2027-01-01): opt-in `ScrimDriver` behind `BrowserDriver` with Playwright still the default; forces `SCRIM_NO_CONSENT_RETRY=1`, requires a `d-oit/scrim` build at or after PR #18, and documents the synthetic DOM typing and scrim session-directory profile limits.
- `136-operator-backup-and-prune-snapshot.md` — BKP-03 done (2027-01-01): the CLI gains `backup create --out <new-file.db>` and the root `npm run backup` alias, both backed by `backupToFile`; a confirmed `retention prune` takes a pre-maintenance snapshot before deleting rows (to `--backup` or beside a local database file) and aborts with no deletion when the snapshot fails, while dry-run takes no snapshot.
- `135-atomic-backup-publication-330.md` — BKP-01 done (2027-01-01, issue #330): `backupToFile` stages `VACUUM INTO` snapshots in a private destination-side directory and publishes them with an atomic no-replace hard link, preserving populated and zero-byte destinations, settling two-writer races with exactly one readable snapshot, failing explicitly when the filesystem cannot hard-link, and running the backup suite on the Windows and macOS CI jobs.
- `134-research-partial-fetch-quota.md` — BUD-06 done (2026-12-25): research runs reserve only the fetch quota that remains today (atomically clamped to the daily fetch cap), cap fetch attempts at the effective reservation, and still return `budget-exhausted` before any call when no fetch quota remains.
- `133-budget-reservation-settlement-race.md` — BUD-05 done (2026-12-25): `BudgetService.settle` no longer expires the reservation it settles, so slow answers and research runs record actual usage instead of failing with `reservation-not-open`; double settlement stays refused.
- `132-baseline-candidate-apply.md` — BCA-01 done (2026-12-25): `eval:retrieval-baseline:apply` validates a saved candidate, re-measures to confirm it matches, shows the review diff, and writes the baseline atomically only with `--apply`; `eval:retrieval-baseline` stays read-only.
- `131-baseline-group-metric-diff.md` — BGM-01 done (2026-12-25): the `eval:retrieval-baseline` review diff now reports primary-only and paraphrase-only group metric changes beside the all-query deltas, with `(none)` transitions when a group appears or disappears; the baseline format and gate stay unchanged.
- `130-baseline-candidate-diff.md` — BCD-01 done (2026-12-25): `eval:retrieval-baseline` prints a readable review diff against the current baseline to stderr while stdout stays candidate JSON; review tests cover unchanged sections, identity and metadata changes, aggregate metric deltas, added/removed/changed queries, and missing or legacy baselines.
- `129-paraphrase-aggregate-floors.md` — PAF-01 done (2026-12-25): `evaluatePath` now checks recall@k, MRR, and hit rate over paraphrase variants only, so a primary gain cannot mask a paraphrase loss; `retrieval-evidence` adds `paraphraseMetrics`/`paraphraseFloor`, missing paraphrase results fail closed, and invariant plus runner tests cover masked paraphrase losses.
- `128-primary-query-loss-gate.md` — PQL-01 done (2026-12-25): `evaluatePath` now fails when any primary query, required or not, loses a hit or drops recall@k/reciprocal rank, even when aggregate and primary floors hold; `retrieval-evidence` adds `primaryFailures`, and focused invariant plus runner tests cover non-required primary hit and rank losses.
- `127-primary-retrieval-floors.md` — PRF-01 done (2026-12-24): `evaluatePath` now enforces recall@k, MRR, and hit-rate floors over primary queries only, so a paraphrase gain cannot mask a primary loss; `retrieval-evidence` adds `primaryMetrics`/`primaryFloor`, and unit plus invariant tests pin masked-loss detection, paraphrase isolation, epsilon tolerance, and empty-primary refusal.
- `126-retrieval-metric-invariants.md` — RMI-01 done (2026-12-24): invariant tests pin retrieval recall and rank math, aggregation, paraphrase grouping, transition symmetry, epsilon tolerance, and aggregate floors; tests only.
- `124-live-run-artifact-identity-317.md` — done (2026-12-23, LRA-01, issue #317): `eval:live` gives every invocation a unique filesystem-safe run ID and creates generated artifacts exclusively, so a same-day retry cannot erase a failed gate run; `--output`/`--output-dir` and the archive-an-acknowledged-failure procedure are documented, and `release:check` stays strict.
- `122-release-publish-skills-ci.md` — done (2026-12-22, REL-02/SKL-01/DOC-01): candidate releases publish tag, GitHub Release, GHCR image, and opt-in tokenless npm; CI installs the verified do-harness CLI for skill lint and discovery checks.

- `117-research-fetch-budget-accounting.md` — done (2026-12-18, BUD-04): research runs count every started fetch attempt, including failed attempts, against `maxFetches` and the daily usage ledger.
- `116-budget-exhaustion-result.md` — done (2026-12-18, BUD-03): budget exhaustion returns an evidence-only `budget-exhausted` answer (HTTP 200) and a typed SSE error event for research, with no extra model, search, or fetch calls.
- `115-daily-budget-caps-entrypoint.md` — done (2026-12-18, BUD-02): per-owner UTC-day caps wired from env into `apps/server`; paid models require all four caps; malformed or partial values fail closed.
- `111-plans-cleanup-skill-distillation.md` — done (2026-12-18): compacted this README, renumbered duplicate plans, closed stale R-21, normalized status lines, and distilled recent lessons into guides; no code or policy change.
- `110-changelog-closeout-102-109.md` — done (2026-12-18): `CHANGELOG.md` entries for merged plans 102–109; docs only.
- `109-retrieval-eval-unmapped-hits.md` — done (2026-12-17): hits map by unique passage ID; per-query `unmappedHits` in evidence and baseline v4.
- `108-retrieval-compare-hit-mapping-292.md` — done (2026-12-17, PR #292 follow-up): distinct matching evidence IDs for recall; unmapped hits keep their rank gap.
- `107-retrieval-regression-gate-287.md` — done (2026-12-16, issue #287): per-query BM25/hybrid regression gate, dataset and evaluator identity digests, required-query policy, paraphrase groups, baseline migration, read-only candidate command.
- `106-release-verification-retry-290.md` — done (2026-12-16, issue #290): `verify-release` serializes runs per repository and tag without cancelling active runs; retry ordering tests and runbook notes.
- `105-eval-live-fail-fast-221.md` — done (2026-12-16, issue #221): `eval:live` stops at the first authentication or provider error and writes no artifact when calls fail.
- `104-typescript7-node26-250.md` — done (2026-12-17, issue #250): TypeScript 7 compiler binary via the `typescript7` alias; Node 26 floor with `@types/node` 26 (ADR 0016).
- `103-docs-discoverability-255.md` — done (2026-12-15, issue #255): verified local run path, MCP host configuration, repaired routes table, plan 101 status flip.
- `102-collections-paging-270.md` — done (2026-12-14, issue #270): cursor-paged collection index with archived browsing end to end.
- `101-research-diff-271.md` — done (2026-12-14, issue #271): offline `research diff` by canonical URL and content-hash sets; content hash in `research show`.
- `100-exact-cache-key-266.md` — done (2026-12-14, issue #266): exact-cache key covers evidence fingerprints, output cap, and model identity; hit-path citation confirmation.
- `099-check-timing-reliability.md` — done (2026-12-14, SIG-01): monotonic check timing and invariant-probe time budget.
- `098-job-lease-ack-safety-269.md` — done (2026-12-13, issue #269): dead-letter capped expired jobs; attempt-scoped lease acknowledgement.
- `097-cli-timestamp-validation-268.md` — done (2026-12-13, issue #268): strict dates and offsets, UTC normalization, instant-aware filters and retention.
- `096-sensor-duration-and-format-closeout.md` — done (2026-12-13, DUR-01): monotonic sensor duration and format strike closeout.
- `095-agent-skill-workflow.md` — done (2026-12-13, AGD-01): mandatory skill selection and rolling do-harness release guidance.
- `094-rendered-prompt-budget-267.md` — done (2026-12-13, issue #267, BUD-01): rendered-input token budget enforced for answer packing and reservation.
- `093-skill-catalog-253.md` — done (2026-12-09, issue #253): advisory large-file guidance and dependency triage flow; validator and contributor discovery already present.

**Plan renumbering (2026-12-18):** `089-policy-enforcement-254.md` → `112-policy-enforcement-254.md`, `090-sensor-implementations.md` → `113-sensor-implementations.md`, and `107-skills-frontmatter-description-293.md` → `114-skills-frontmatter-description-293.md`; task IDs and evidence are unchanged.

Older milestone plans remain as historical evidence. Their detailed task
records and stable IDs are retained; use this queue and the generated index
rather than stale "next suggested task" notes to choose new work.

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
5. Plan file numbers are unique. If concurrent work creates a duplicate
   number, renumber the later file, update its references, and keep every
   task ID unchanged (plan 034 precedent, repeated in plan 111).
