# Changelog

All notable changes to do-sift are documented here. Format based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning is SemVer
with an explicit 0.x compatibility policy (minor = breaking, patch = safe).

## [0.1.0] — UNRELEASED

### Added

- Opt-in `ScrimDriver` (plan 138, SCRIM-02): `@do-sift/browser-driver` adds
  `ScrimDriver` behind the existing `BrowserDriver` seam and an explicit
  `launchBrowserDriver` choice while Playwright stays the default. The driver
  requires a `d-oit/scrim` build at or after PR #18, forces
  `SCRIM_NO_CONSENT_RETRY=1`, and documents two limits: typing uses synthetic
  DOM events (`isTrusted=false`), and profile sessions use scrim `--session`
  directories instead of Chromium profiles with no interactive login screen.
- `ScrimDriver` now cleans up driver-created temporary `--session` directories
  after `close()` and preserves caller-supplied profiles by default (plan 139).

### Changed

- macOS CI runs on a pinned arm64 image (plan 121, issue #312): `check-macos`
  now uses `macos-26` (arm64, the current documented image) instead of the
  `macos-15-intel` x86_64 pin, which retires in August 2027
  (actions/runner-images#13045). The label stays pinned rather than
  `macos-latest`, the standard arm64 specification is enough for the suite in
  the measured time, and the CI contract now fails if the job drifts back to
  `macos-latest` or an `-intel` label.

### Fixed

- Backup publication no longer replaces existing paths (plan 135, BKP-01, issue
  #330): `backupToFile` now writes the `VACUUM INTO` snapshot to a private
  staging directory beside the destination and publishes it with an atomic
  no-replace hard link. A populated or zero-byte destination stays unchanged
  byte-for-byte, two racing writers yield exactly one success and one readable
  snapshot, and a failed staging or publication cleans its staging files and
  leaves no incomplete final file. Filesystems without hard-link support fail
  explicitly; the local filesystem requirements are documented in
  `docs/deployment.md`. The Windows and macOS CI jobs now run the backup test
  suite so hard-link publication is checked on NTFS and APFS.

- Research partial fetch quota (plan 134, BUD-06): a research run now reserves
  only the fetch quota that remains for the owner today, up to its configured
  `maxFetches`, instead of reserving the full `maxFetches` and failing with
  `budget-exhausted` when fewer fetches remain. The reservation clamp is atomic
  inside the usage-ledger transaction; the run caps its fetch attempts at the
  effective reservation and still refuses with `budget-exhausted` before any
  search or fetch when no fetch quota remains.

- Budget reservation expiry and settlement race (plan 133, BUD-05): a slow
  answer or research run that finishes after its reservation deadline now
  settles its actual token, search, and fetch usage instead of failing with
  `reservation-not-open`. Expired reservations stay settleable, late actual
  usage still holds against the daily cap, and a second settlement is still
  refused.

- Paraphrase-only retrieval aggregate floors (plan 129): `npm run eval:offline`
  now checks recall@k, MRR, and hit rate over paraphrase variants separately
  from primary queries, so a primary gain cannot hide a paraphrase loss.
  Evidence adds `paraphraseMetrics` and `paraphraseFloor`; the baseline format
  and existing floors stay unchanged.

- Primary per-query retrieval losses (plan 128): `npm run eval:offline` now
  fails when any primary query, required or not, loses a hit or drops
  recall@k/reciprocal rank. A non-required primary loss can no longer pass on
  recovered aggregate means, and the evidence adds `primaryFailures` beside
  `requiredFailures`.

- Primary-only retrieval aggregate floors (plan 127): `npm run eval:offline`
  now checks recall@k, MRR, and hit rate over primary queries separately from
  paraphrase variants, so a paraphrase gain cannot hide a loss on a primary
  query. The baseline format and all-query floors stay unchanged.

- Live evaluation runs no longer erase each other (plan 124, issue #317):
  `npm run eval:live` now gives every invocation its own run ID —
  `live-run-<provider>-<model>-<UTC timestamp>-<suffix>.json` — and creates
  generated filenames exclusively, retrying a collision with a fresh suffix
  instead of truncating the file. A failing run followed by a same-day passing
  retry of the same model therefore leaves both artifacts readable, and
  `release:check` still reports the unresolved failure. `--output` keeps its
  documented overwrite of an exact path, `--output-dir` relocates generated
  filenames, and the runbook documents acknowledging a superseded failure by
  archiving it without losing the evidence.

- Capacity auto-retry no longer gives up after one retry (plan 123, plan 120
  follow-up): a run whose `check-macos` job is cancelled before its first step
  is requeued until it reaches `MAX_RETRIES` (5) attempts, because the hosted
  macOS capacity window can outlast a single attempt — run 51141994504 lost the
  runner four times over an hour while every other job was green, leaving the
  run permanently red. The bound still terminates, every attempt is
  re-classified, a genuine failure is still refused, and the macOS check is
  never waived.

- Workspace console errors (plan 118, WSE-01): a failed request now shows the
  server's own error text (for example `invalid-token: no usable token`)
  instead of a generic status line. Non-JSON, empty or non-string error bodies
  fall back to `HTTP <status>` and never echo a proxy page or token.

- Guardrails policy floor (plan 118, GRD-06): a policy that drops `navigate`
  from the browser's site-scoped actions, removes `type-credential`, or loses a
  shipped prohibited action is now rejected at kernel startup and by the
  `guardrails` check, not only when the JSON and the Rego export disagree.

### Added

- Operator backups and pre-maintenance snapshots (plan 136, BKP-03): the CLI
  gains `backup create --out <new-file.db>` and the root `npm run backup`
  alias, which call `backupToFile` and refuse existing paths and remote
  database URLs. A confirmed `retention prune` now takes a pre-maintenance
  snapshot before deleting rows, to `--backup <new-file.db>` or beside a local
  database file as a timestamped snapshot, and prunes nothing if the snapshot
  fails; dry-run takes no snapshot and rejects `--backup`. The snapshot path
  is printed as `backup_path` and included as `backupPath` in the JSON
  receipt.

- Guarded baseline candidate apply (plan 132): `npm run eval:retrieval-baseline:apply -- <candidate.json>` validates a saved candidate, re-measures the frozen dataset to confirm it still matches, and prints the review diff. It writes `evals/baselines/retrieval-baseline.json` atomically only with `--apply`; without the flag it is a dry run. Stale, invalid, or legacy candidates fail without writing, and `eval:retrieval-baseline` stays read-only.

- Baseline group metrics in the candidate diff (plan 131): `npm run eval:retrieval-baseline` now reports primary-only and paraphrase-only recall@k, MRR, and hit-rate changes beside the all-query metric deltas. A loss in one group stays visible even when the all-query average holds, and a group missing from one baseline prints `(none)`. The baseline format, dataset, and gate stay unchanged.

- Baseline candidate review diff (plan 130): `npm run eval:retrieval-baseline` now prints a readable diff against the current baseline on stderr while candidate JSON stays on stdout. Reviewers see identity and metadata changes, aggregate metric deltas, and added, removed, or changed per-query records; the command still never writes the baseline, and missing or legacy baselines still emit the candidate without a diff.

- Plugin process isolation gate, R-04 (plan 125, issue #172; ADR 0017): the
  new workspace package `@do-sift/isolation` runs one plugin inside its own
  Node child process behind a versioned stdio JSON protocol (v1). The child is
  launched with `--permission`, an fs-read allowlist for the plugin bundle
  only, `--disallow-code-generation-from-strings`, a scrubbed environment (no
  inherited variables, no secrets) and `--max-old-space-size`, so filesystem,
  child processes, worker threads, addons and (on Node 26) sockets are denied.
  Capabilities (`logger`, `events`, `network.assertHostAllowed`,
  `secrets.resolve`, `guardrails.*`) are brokered request/response frames
  authorized in the parent. Per-request wall clock, heap, output-byte and frame
  caps kill the child and bound restarts; a crash rejects pending requests with
  a typed `IsolationError`. Hostile fixtures cover each escape path in ADR 0014
  (fs, dynamic import, process, secrets, prototype mutation, floods, CPU/heap,
  forged frames) and `plugin-search-fixture` returns identical results through
  the isolated host. Untrusted plugin loading stays disabled: nothing is wired
  into `apps/server` and the residual platform gaps are named in
  `docs/plugin-isolation.md`.

- Automatic retry of a capacity-cancelled `check-macos` run (plan 120, issue
  #311): a CI run whose only non-success job is `check (macos, fast +
analytics)` cancelled before its first step (`steps: []`) is now requeued by
  `ci-auto-retry.yml` within one trigger, so `verify-gate` re-evaluates without
  a manual `gh run rerun`. A genuinely failed job and a superseded run are
  refused with a logged reason, the retry is bounded by `run_attempt`, and an
  unreadable Actions API fails closed. The macOS check is never waived.

- Release publication and CI skill checks (plan 122): `release.yml` now
  publishes a validated release candidate for the exact green `main` commit —
  a non-force `vX.Y.Z` tag, an immutable GitHub Release with the source
  archive, SBOM, and checksums, a GHCR image pushed with build provenance, and
  an opt-in tokenless npm publish when `vars.PUBLISH_NPM` is `true`. The
  candidate receipt dispatches `verify-release` after publication, and dry
  runs or recoveries write nothing. The Linux CI check job also installs the
  pinned upstream `do-harness` CLI after checksum and attestation
  verification, then runs `do-harness lint` and a deterministic
  `do-harness skills suggest` assertion for `prepare-release`.

- Research history as JSON (plan 118, CLI-02): `research list --format json`
  prints one deterministic `{"schemaVersion":1,"runs":[…]}` envelope with
  redacted questions by default (opt in with `--show-question`), instead of
  ignoring the flag and printing a table. Runs are ordered by instant, so a
  legacy whole-second timestamp no longer outranks a later millisecond one,
  and ties break by id. `usage show --day` rejects impossible calendar days
  such as `2026-02-29` instead of silently reporting no usage.

- Research fetch budget accounting (plan 117, BUD-04): research runs now
  count every started page fetch attempt, including failed attempts, against
  `maxFetches` and the daily usage ledger. Failed fetches can no longer let a
  run attempt extra hits or under-report daily fetch usage.

- Budget exhaustion results (plan 116, BUD-03): daily budget exhaustion no
  longer returns HTTP 500 on `/api/answer`. The answer path returns an
  evidence-only 200 response with `degradationReason: "budget-exhausted"` and
  makes no model call; the answer is not cached. `/api/research` reports the
  same condition as a typed SSE `error` event with `code: "budget-exhausted"`
  and makes no search or fetch call, and the HTTP receipt no longer counts it
  as a server error. Tests and docs record the contract.

- Daily budget caps in the server entrypoint (plan 115): `apps/server` now
  wires `DO_SIFT_DAILY_MAX_INPUT_TOKENS`, `DO_SIFT_DAILY_MAX_OUTPUT_TOKENS`,
  `DO_SIFT_DAILY_MAX_SEARCH_CALLS`, and `DO_SIFT_DAILY_MAX_FETCHES` into the
  usage ledger per owner per UTC day. All four must be set together as
  non-negative integers, and `DO_SIFT_MODEL_PAID=1` now refuses startup
  without them, so paid model calls are bounded across a day as well as per
  call. Malformed or partial values fail closed.

- Per-query retrieval regression gate and hit-mapping fixes (issue #287,
  plans 107–109; follow-ups #292, #297, #298): `npm run eval:offline` now
  compares BM25 and hybrid retrieval per query against a reviewed baseline
  (v4) with dataset content and per-path evaluator digests (ranking config,
  embedding model, `RRF_K`). Required queries fail when a hit is lost or
  recall@k or reciprocal rank drops, even if aggregate means recover;
  paraphrase variants stay grouped under their source query, and missing,
  duplicate, or empty results are reported. Hits map to corpus entries by
  unique passage ID, so duplicate corpus text cannot collide and original
  ranks are kept when an excerpt is unmapped; each query record stores
  `rankedEvidenceIds` and `unmappedHits`. Legacy baselines fail closed with
  a migration message, and `npm run eval:retrieval-baseline` prints a
  candidate JSON without writing.

- Skill frontmatter description validation (issue #293, plan 114):
  `npm run skills:check` now parses top-level `name` and `description`
  fields line by line, so an empty `description:` can no longer capture the
  next frontmatter field and pass the 20-character minimum. Matching outer
  quotes are unwrapped; null, whitespace-only, nested-only, and CRLF
  descriptions fail closed, while the directory/name, referenced-script, and
  body-length checks keep their behavior.

- Release verification retry receipts (issue #290, plan 106):
  `verify-release.yml` now serializes runs per repository and release tag
  and does not cancel active runs, so two dispatches for one tag cannot let
  a slower older result supersede a later verification. `plans/RELEASING.md`
  documents the retry behavior.

- `eval:live` fail-fast (issue #221, plan 105): the live eval runner now
  stops at the first authentication or provider error and writes no output
  artifact, including when earlier cases succeeded. A completed call with
  unresolved citations still scores; the paid live re-measure stays
  owner-gated.

- Node 26 floor and TypeScript 7 compiler alias (issue #250, plan 104): the
  supported runtime floor rises from Node 24 to Node 26 (`engines.node`,
  `.nvmrc`, Volta pin, `@types/node` 26, CI matrix; ADR 0016), and the OIDC
  JWK type moves to `webcrypto.JsonWebKey`. TypeScript 7 runs as the
  Go-native `typescript7` compiler binary for the `typecheck` and `build`
  sensors, while `typescript` stays at 6.x for `typescript-eslint` and the
  compiler-API scripts.

- Documentation discoverability (issue #255, plan 103): the contributor
  guide gains a verified "Run it locally" path (server, SSE search, CLI, MCP
  bridge), `docs/api.md` gains an MCP host configuration example and a
  repaired routes table, and the docs hub links both. Docs only; no behavior
  change.

- Cursor-paged collections and archived browsing (issue #270, plan 102):
  `GET /api/collections` accepts an optional opaque `cursor` and an
  `includeArchived` flag and returns `nextCursor` when more rows exist,
  keeping the existing no-cursor response shape. The web console adds a
  keyboard-accessible "Load more" button and an "Include archived"
  checkbox with busy, empty, retry, and end states; archived rows are
  labelled. Owner and tenant scope applies on every page.

- Offline research run diff (issue #271, plan 101): `research diff --owner
<id> --from <request-id> --to <request-id>` compares two stored search
  runs by canonical URL and distinct content-hash sets, grouping sources
  into added, absent-from-second-run, changed, unchanged, and unknown
  (missing or ambiguous hashes) with counts, document ids, and hashes; run
  status is reported separately and incomplete runs are flagged. JSON output
  is deterministic (schema version, fixed key order, URL-sorted groups);
  questions are never emitted; `--out` refuses to overwrite. `research show`
  now also exposes the stored content hash per document.

- Exact-cache invalidation on model/evidence change (issue #266, plan 100):
  the key digest now carries ordered packed-evidence fingerprints
  (`contentHash:passageId`, order preserved), the synthesis output cap, and a
  model revision derived from the composed model identity; the key prefix
  bumps to `ans:v2:` so legacy entries miss safely. A cache hit serves its
  receipt only after every stored citation still resolves in tenant/owner
  scope; unresolved citations degrade to evidence-only with zero model calls.

- Job lease retry and acknowledgement safety (issue #269, plan 098): expired
  jobs at `maxAttempts` are dead-lettered before another eligible job is
  claimed; `complete` and `fail` now require the claimed attempt and atomically
  reject stale, expired, repeated, or cross-owner acknowledgements. The API
  migration and inclusive lease-deadline semantics are documented in
  `docs/architecture/README.md`.

- Verification timing reliability (plan 099): check-runner durations now use
  monotonic high-resolution time, avoiding negative values after wall-clock
  corrections. Invariant probes keep 30-second child-process limits with a
  60-second outer test budget.

- CLI timestamp validation (issue #268, plan 097): research bounds and
  retention cutoffs now strictly validate calendar dates and offsets, normalize
  to UTC instants, reject timezone-less date-times and reversed ranges, and
  preserve inclusive UTC date-only bounds. Invalid confirmed cutoffs stop
  before database queries or mutations.

- Rendered-prompt budget enforcement (issue #267, plan 094): answer packing
  and reservation now use the same provider-rendered input estimate as dispatch,
  including message framing and schema overhead. If no passage fits, the answer
  returns the highest-ranked stored evidence without a synthesis call,
  reservation, cache entry, or false synthesis receipt. Missing provider usage
  uses the same rendered estimate; actual provider usage remains authoritative.

- CI failure triage (issues #181/#183, plan 075): an advisory six-category
  failure classifier (`scripts/ci-diagnostics.ts`) plus a triage policy in
  `docs/ci-failure-triage.md` — deterministic test failures are never retried
  into a pass, and every other class names its next action — and a
  `deps`-sensor regression guard that fails any Dockerfile stage running
  `npm ci`/`npm install` without the canonical `.npmrc` in that stage.

- Analytics benchmark closeout (issue #154, plan 057): the offline analytics
  benchmark harness now reports cold and warm query timing with p50/p95 and
  run-to-run variance (`--runs`), on-disk storage size (`--disk`/`--disk-only`),
  and full environment metadata (CPU model, total RAM, libSQL version), and
  exits non-zero if repeated runs disagree — so equivalence is checked
  mechanically rather than by eye. Recorded baselines at 10k/100k/250k/500k
  rows on a second environment confirm plan 046's adopt decision (8.5–38×
  query-time advantage at 100k–500k, DuckDB completing 1M rows where the
  libSQL path is memory-bound), and a Parquet scan/export measurement
  (export ~4× smaller than SQLite at 500k, single-digit-millisecond filtered
  reads) is recorded without promoting a Parquet writer (plan 052 still
  applies). No production dependency or runtime behavior changes.

- Multi-tenant isolation closeout (issue #120, plan 035): the remaining
  storage entry points that could cross a tenant boundary — `searchPassages`,
  `searchByEmbedding`, `hybridSearch`, the embedding/noise backfills, and the
  model-dimension probe — now take the caller's owner and optional tenant, so a
  runtime bound to one tenant cannot read or rewrite another's passages through
  a retrieval path. A principal's tenant claim is checked against the membership
  record before a runtime is resolved. The CLI gained `--tenant` on every data
  command, `retention prune` is tenant-aware, and `tests/security/cross-tenant-scope.test.ts`
  pins the boundary. New invariant INV-008 (cross-tenant isolation) and
  `docs/multi-tenant-auth.md` limits rewritten to match what is actually
  enforced.
- Documentation hub and link gate (issue #121, plan 036): `docs/README.md`
  indexes every guide, `docs/architecture/README.md` explains how the pieces
  fit, `docs/contributing-guide.md` walks a plugin from manifest to tests, and
  `docs/decisions/README.md` indexes the ADRs. A new `links` sensor
  (`scripts/markdown-links.ts` + `scripts/docs/links.ts`) checks every relative
  link and heading anchor across the repo and runs in `npm run check`, the
  dev-signal harness, and `do-harness.toml`; new invariant INV-009.
- Python interop via a local MCP server (issue #122, plan 037 + ADR 0010): the
  engine exposes its research/answer/evidence surface over the Model Context
  Protocol on stdio (`packages/server/src/mcp.ts`, `apps/mcp/src/index.ts`), so
  a Python process can call the tool surface without a Python dependency inside
  the engine. The sidecar alternative was evaluated and deferred; no `.py` file
  enters maintained code (INV-001). Risks R-18/R-19 recorded.
- Keyed Marginalia support, price-gated model composition, a synthesis audit
  trail, and a nightly live run (issue #123, plan 038): the Marginalia adapter
  accepts a secret NAME (`DO_SIFT_SEARCH_API_KEY_SECRET`) and switches to the
  keyed `api2` endpoint, keeping the verified keyless legacy path as the
  default and refusing startup on a named-but-missing key; `apps/server` now
  composes the answer-path model **through the model router**, so
  `DO_SIFT_MODEL_PAID` requires verified per-1M pricing plus a dated sources
  entry and `DO_SIFT_MODEL_MAX_COST_MICRO_USD` bounds one call's worst case;
  every synthesis attempt writes an append-only `synthesis_calls` row
  (migration `0013`) with provider, model, tokens, verified price in integer
  micro-USD, outcome, and failure kind; `npm run eval:e2e` exercises the whole
  search → evidence → synthesis → citation path in one process, refusing live
  runs without opt-in, owner approval, and a dated terms record; and
  `.github/workflows/nightly-live.yml` runs it nightly, skipping visibly when
  no credentials are configured. The live gate's thresholds gained
  `minMeanQuality: 0.95`. The Marginalia keyed path and any paid spend remain
  owner-gated (EXT-G1, EXT-G2) — no key, no call, and no money were used.

- Degradation honesty as an enforced contract (issue #127): the answer path now
  degrades instead of failing — a model-provider error answers from stored
  evidence with `evidenceOnly: true`, and citation validation flags unresolved
  claims per claim rather than dropping the answer or repairing citations. Every
  degraded answer carries a `degradationReason` receipt (`no-evidence`,
  `citation-invalid`, `model-failed`). `evals/degradation/` injects eight failure
  scenarios (search returns nothing, search provider timeout, model synthesis
  failure, answer storage full, evidence storage full, citation resolution
  failure, partial citation failure, cross-question evidence) and asserts the
  exact user-facing message plus the internal `answer.degraded` and
  `http.request` receipts, with a negative receipt assertion where nothing
  should degrade. `npm run check` enforces a degradation-honesty score of 1.0
  computed from that suite instead of manual labels. Each run is recorded in
  `evals/degradation/history.json` and surfaced in the evals dashboard with
  per-run diffs, lifetime per-bucket totals, and a recency-weighted coverage
  note that reports a reason bucket whose share of runs shrank or grew. Plan
  records: `plans/020`–`023` and `plans/025`–`031`.

- Ethical guardrails as code (issue #124, ADR 0005): the browser/computer
  boundaries are now a standalone declarative policy
  (`packages/contracts/src/guardrails.json`) evaluated by a typed engine in
  `@do-sift/contracts`. The kernel validates the policy at construction,
  refuses one that weakens the shipped guarantees, and injects a
  capability-scoped `context.guardrails` that both harnesses consult for
  every action; prohibited stealth/CAPTCHA classes, the LinkedIn
  default-deny, grants, and computer consent are policy decisions covered by
  `tests/security/guardrails.test.ts`. Guides for extension live in
  `docs/guardrails.md`.
- Guardrails Rego export and sync gate (issue #124 follow-up; plans 039–041,
  ADR 0011; PRs #138, #140): `policies/guardrails.rego` ships an OPA-readable
  mirror of `guardrails.json` (execution stays in the TypeScript evaluator; no
  OPA binary). `scripts/guardrails-check.ts` parses the Rego data sets and
  compares each with the JSON in both directions, so a missing, misplaced,
  comment-only, or stale value fails the gate. It runs in `npm run check:fast`
  and as the `guardrails` dev-signal sensor in `npm run signals` and
  `do-harness.toml`; a parity test keeps every `scripts/check.ts` step
  registered as a sensor.
- FND milestone: plugin kernel (`packages/kernel`) with manifest validation,
  capability grants, and lifecycle; shared contracts (`packages/contracts`);
  sample plugin; verification harness (`scripts/`); agent foundation
  (`AGENTS.md`, `.agents/skills/`, `plans/`); CI/security/scorecard/release
  workflow skeletons.
- Packaged service entrypoint (`apps/server`, OPS-05): env-configured
  composition of storage, auth, the RET-04 runtime, and the HTTP server;
  fail-closed provider selection (labeled fixtures only — live adapters
  stay behind their recorded gates); `/healthz` liveness route; the Docker
  image CMD now runs the service with a real healthcheck (build-time
  offline eval unchanged).
- First live search adapter (`plugin-search-wikipedia`, SRC-06): free,
  keyless MediaWiki action API behind the recorded terms gate
  (`plans/sources.md`, checked 2026-09-14); entrypoint live mode fetches
  pages through safe-fetch with every hop checked against the site-access
  policy (`DO_SIFT_FETCH_ALLOWLIST`). Content is CC BY-SA — the evidence
  store preserves attribution per passage.
- Plain-text content path (SRC-07): live page content now comes from the
  MediaWiki plain-text extract endpoint (`prop=extracts&explaintext=1`,
  same permitted host and terms) — no HTML-stripping pipeline exists, so
  template metadata cannot leak into stored passages. Fixes QUAL run-001
  finding F1; QUAL run-002 re-measured the same 8 live questions:
  extraction cleanliness 0.31 → 0.56, overall mean 0.775 → 0.85
  (single-annotator authorial labels, limits in docs/quality-gate.md).
  safe-fetch gained an opt-in `headers` option, and every live request
  carries a descriptive User-Agent per the Wikimedia UA policy (2026).
- Respectful 429 handling (SRC-07, 2026-09-14 policy research): the
  search adapter's single bounded retry honors `Retry-After` exactly
  (delay-seconds or HTTP-date), never retries before the instructed
  delay, and refuses to retry at all when the instruction exceeds the
  bounded cap — or when no usable header arrives and the 5 s etiquette
  floor does not fit the cap (never hot, never early).
