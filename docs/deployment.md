# Deploying do-sift

Status: pre-alpha, **single-owner**. Plan 000's non-goal applies: no public
multi-user deployment before the OPS/QUAL gates are met. This document
describes the supported deployment shape today and the knobs that exist.

## Architecture in one paragraph

The host wires four pieces together: the **storage plugin** (libSQL —
local file or Turso remote), the **auth service** (owner allowlist; OIDC
bearer tokens, or a loopback-only dev bypass), the **research/answer
services** (safe-fetch + site-access policy + budgets + citation gate),
and the **HTTP server** (`createResearchServer` on Node's `node:http`).
The packaged entrypoint composes them through the `createRuntime` seam
(`packages/server/src/runtime.ts`, RET-04: one options object wires
repositories, budgets, research embed-on-store, and answer hybrid
retrieval), then serves the runtime over HTTP.
Plugins never touch the network or filesystem directly; the kernel mediates
via capability-checked services (ADR 0004).

## Configuration

Storage is configured through environment variables, mapped onto the
storage plugin by `storageConfigFromEnv` (packages/plugins/plugin-storage):

| Variable                       | Meaning                                                           | Default           |
| ------------------------------ | ----------------------------------------------------------------- | ----------------- |
| `DO_SIFT_DB_URL`               | libSQL URL: `file:do-sift.db` (local) or `libsql://…` (Turso)     | `file:do-sift.db` |
| `DO_SIFT_DB_AUTH_TOKEN_SECRET` | NAME of the secret holding the Turso auth token (never the token) | unset             |
| `DO_SIFT_DB_MIGRATIONS_DIR`    | Directory of numbered migrations applied at activation            | `migrations`      |

Rules the storage plugin enforces (fail closed):

- A **remote** URL requires the exact DB hostname in the plugin manifest's
  `permissions.networkHosts` AND an auth-token secret that resolves through
  the kernel's secret service. The token itself never lives in config or
  env — the host's `secretResolver` decides the backing store (the OS
  keychain is the sanctioned choice; see ADR 0005 / CMP-03).
- Remote Turso use additionally requires a dated entry in
  `plans/sources.md` before going live (commercial-terms gate).

### Auth

`AuthService` (packages/auth) is the only documented entry to owner-scoped
data. Configure an owner **allowlist** and either:

- an OIDC verifier (`OidcVerifier` interface; the stub
  `StaticOidcVerifier` is for tests/local only — a real provider needs its
  own sources.md entry), or
- the **dev bypass**: `devBypass: true` acts as the configured `devOwner`
  for token-less requests from literal loopback addresses
  (127.0.0.0/8, ::1). Hostnames like `localhost` deliberately never count.
  Keep `devBypass: false` in anything resembling production.

#### Multi-tenant auth (issue #120)

A pluggable `AuthProvider` contract now sits above that door
(`packages/contracts/src/auth.ts`): a provider resolves a verified
`AuthPrincipal` — `(tenantId, userId, roles)` — and storage is scoped by
tenant as well as owner. Two implementations ship:

- `OwnerAllowlistAuthProvider` (`@do-sift/auth`) keeps the single-owner shape
  above and reports its owners inside one tenant (default `default`), so an
  existing deployment upgrades with no tenant claim and no data move
  (migration 0011 backfills every row to `default`).
- `@do-sift/plugin-auth-oidc` is the multi-tenant door: it verifies the
  bearer token with an injected OIDC verifier, maps a configurable `tenant`
  claim (or an explicit default tenant) to the principal, and refuses a
  missing or unpermitted tenant. Set `tenantAllowlist` to make the
  deployment's tenant set exhaustive.

`Repositories`, `BudgetService`, and `JobQueue` are bound to one tenant;
retrieval derives the tenant from the owner row; migration triggers abort any
write whose `(tenant_id, owner_id)` pair does not match an `owners` row.
Capability grants additionally evaluate per tenant and per user
(`Kernel.grantTenant` / `Kernel.grantUser` / `Kernel.authorizeForPrincipal`).
Read [docs/multi-tenant-auth.md](multi-tenant-auth.md) before exposing a
shared instance: HTTP composition is still one runtime per process, so a
sharded deployment runs one process per tenant behind the proxy.

## Network exposure

The server speaks plain HTTP on whatever interface you bind it to and has
**no TLS and no rate limiting**. Therefore:

- Preferred: bind to loopback only and keep the whole stack on one machine.
- If it must be reached remotely, put an authenticating reverse proxy
  (Caddy/nginx) in front that terminates TLS, authenticates the caller, and
  adds rate limiting. The packaged entrypoint currently has only a stub OIDC
  verifier, so the proxy authentication is mandatory until a real verifier is
  configured; do not enable the dev bypass on a public or container-published
  interface.
- The proxy must keep the upstream private/loopback, preserve
  `X-Content-Type-Options: nosniff`, match the exact `/api/*` request target
  before forwarding, and enforce body/read-time limits. Restrict `/healthz`
  and `/readyz` to the monitoring network. do-sift does not treat forwarded
  headers as authentication.

### HTTP contract and operational receipts

The two health endpoints have different purposes:

- `GET /healthz` is unauthenticated liveness. It returns the constant
  `{"ok":true}` and does not inspect storage, providers, or owner data.
- `GET /readyz` is readiness. The packaged entrypoint probes the configured
  libSQL connection with `SELECT 1`; a failed or stalled probe returns `503`
  with `{"ok":false}` within the server's one-second probe deadline. Concurrent
  probes share one in-flight check. It does not call search or model providers
  and does not expose data or secrets.

`POST /api/research` and `POST /api/answer` require
`Content-Type: application/json` (parameters such as `charset` are accepted)
and reject bodies over 8,192 bytes with `413`. JSON shape/question errors are
`400`; an unsupported media type is `415`; a body that stalls for ten seconds
is `408`. Error responses close the request connection after flushing, so an
unread upload is not drained indefinitely. Every HTTP response carries a
server-generated `X-Request-Id`, and SSE events include the same correlation
ID. Operational receipts are structured JSON with only the request ID, method,
fixed route path (never raw path parameters), status, outcome, and duration.

### Upstream Provider Request Etiquette

All outbound requests to upstream providers (Wikipedia, Marginalia, and OpenAI-compatible model hosts) adhere to an explicit request etiquette contract:

- **Contactable Identity Header**: Outbound HTTP requests send a versioned, policy-compliant `User-Agent` header containing the maintainer contact URL (`do-sift/<version> (research-with-receipts engine; +https://github.com/d-oit/do-sift)`).
- **Sequential Pacing & Serialization**: Upstream calls are paced and serialized per provider instance to eliminate hot concurrent bursts.
- **`Retry-After` Handling**: When an HTTP 429 response is received, any instructed delay duration in `Retry-After` (delay-seconds or HTTP-date) is respected up to a bounded cap (5,000 ms).
- **Bounded Retries & Timeouts**: Requests time out within explicit bounds (10s adapter timeouts, 15s transport backstops) and perform at most one retry for transient errors (e.g. 429 or 504 gateway responses) — never executing hot retry loops.
  The entrypoint writes those receipts to stdout; bodies, authorization
  headers, prompts, fetched passages, and provider/model responses are not
  logged.

### Metrics (#67)

`GET /metrics` serves Prometheus text exposition (version 0.0.4) from
in-process counters. The packaged entrypoint always enables it; embedders
enable it by passing a `MetricsRegistry` to `createResearchServer`. It requires the same owner bearer token as the API routes; an
unauthenticated scrape is refused. Counters cover request totals by method,
fixed route, outcome, and status; request duration sums and counts per route
and outcome; and suspect-answer evidence (`do_sift_answer_suspect_total`,
`do_sift_answer_suspect_passages_total`). Routes outside the fixed set are
labelled `other`, so unknown paths cannot grow cardinality. Counters reset on
process restart; scrape them from a single instance or aggregate with
`sum()` across instances.

### Owner and evidence CLI (#67)

`apps/cli` reads the same libSQL database as the server. Every command except
`backup create` (which writes a new snapshot file), the confirmation-gated
`retention prune*` commands, and `collections backfill` is read-only; none
migrates or creates schema. `collections backfill` only fills null evidence
metadata snapshots and never rewrites an existing one. Pass the database with
`--db` or `DO_SIFT_DB_URL`; the CLI does not read any auth token from the
environment.

```bash
npx tsx apps/cli/src/index.ts backup create --out backup.db --db file:do-sift.db
npx tsx apps/cli/src/index.ts owners list --db file:do-sift.db
npx tsx apps/cli/src/index.ts usage show --owner <id> --day 2026-10-14 --db file:do-sift.db
npx tsx apps/cli/src/index.ts evidence list --owner <id> [--limit 50] --db file:do-sift.db
npx tsx apps/cli/src/index.ts evidence export --owner <id> --out evidence.json --db file:do-sift.db
npx tsx apps/cli/src/index.ts research list --owner <id> [--limit 50] [--since YYYY-MM-DD|ISO] [--until YYYY-MM-DD|ISO] [--status completed|failed|pending|degraded] [--show-question] --db file:do-sift.db
npx tsx apps/cli/src/index.ts research show --owner <id> --request <id> [--show-question] [--out receipt.json] --db file:do-sift.db
npx tsx apps/cli/src/index.ts research diff --owner <id> --from <request-id> --to <request-id> [--format table|json] [--out diff.json] --db file:do-sift.db
npx tsx apps/cli/src/index.ts report answer --owner <id> --answer <id> [--format json|markdown|html|bibtex] [--include-question] [--out report.md] [--checksum] [--manifest] --db file:do-sift.db
npx tsx apps/cli/src/index.ts report collection --owner <id> --collection <id> [--format json|markdown|html|bibtex] [--include-annotations] [--out report.md] [--checksum] [--manifest] --db file:do-sift.db
npx tsx apps/cli/src/index.ts report verify --in report.md [--sidecar report.md.sha256] [--manifest] [--manifest-file manifest.json]
npx tsx apps/cli/src/index.ts collections backfill --owner <id> [--collection <id>] [--dry-run] --db file:do-sift.db
npx tsx apps/cli/src/index.ts retention prune --owner <id> (--retention-days <n> | --cutoff <ISO|YYYY-MM-DD>) [--dry-run] [--confirm] [--prune-collections] [--backup <new-file.db>] [--out receipt.json] --db file:do-sift.db
npx tsx apps/cli/src/index.ts retention prune-changes --tenant <id> (--retention-days <n> | --cutoff <ISO|YYYY-MM-DD>) [--dry-run] [--confirm] [--out receipt.json] --db file:do-sift.db
```

`backup create` writes a consistent standalone snapshot to a new file through
`backupToFile` and fails if the path already exists.
`npm run backup -- --out <new-file.db>` is the same command. It supports local
libSQL databases only and refuses remote URLs with the Turso guidance.

A confirmed `retention prune` takes a pre-maintenance snapshot before it
deletes any row: to `--backup <new-file.db>` when given, or beside a local
database file as a timestamped snapshot. If the snapshot fails, the command
exits `1` and prunes nothing. Dry-run makes no snapshot and rejects
`--backup`.

`research list` and retention `--cutoff` values accept strict `YYYY-MM-DD`
dates as UTC (midnight for `since`/cutoff, the full UTC day for `until`) or
date-times with an explicit zone: `YYYY-MM-DDTHH:mm:ss[.S|.SS|.SSS]Z` or
`YYYY-MM-DDTHH:mm:ss[.S|.SS|.SSS]±HH:MM`. Date-times without a zone are rejected
instead of using the machine's local timezone. Fractions are limited to
milliseconds; calendar dates and offsets are validated before queries or
mutations.
Seconds must be 00–59; leap-second timestamps are rejected.

Every data command requires an explicit `--owner`. `evidence export`, `research show --out`,
`research diff --out`, and
`report answer --out` write a new file and fail if the path already exists. Sensitive question text
is redacted as `[REDACTED]` by default unless `--show-question` is provided (or `--include-question`
for `report answer`), and raw page contents (`documents.raw_text`) or passages are never exposed.
`research diff` compares two stored search runs fully offline (zero network and zero model calls):
it groups canonical URLs by their distinct stored content hashes into `added`,
`absent-from-second-run` (never called "deleted"), `changed`, `unchanged`, and `unknown` (missing
or ambiguous hashes — never guessed) groups, reports run status separately and warns when a run is
incomplete, so an empty group cannot imply a source was deleted. Its JSON output has a schema
version, fixed key order, and URL-sorted groups, so identical inputs always produce identical
bytes.
`report collection` renders the collection title/description, every attached
reference (not only the first 100 shown in the workspace view) up to the
10,000-attachment safety ceiling, and only snapshotted evidence; above the
ceiling it exits `1` rather than truncating. It omits owner notes unless
`--include-annotations`; when `--out` is used, the command prints the
lowercase SHA-256 of the written bytes, and `--checksum` also writes
`<out>.sha256` in `sha256sum` format (`<hex>  <basename>`). `--checksum`
requires `--out`; if the sidecar cannot be written, the report remains and
the command exits `1`. `--manifest` also requires `--out` and writes
`<out>.manifest.json` with `manifestVersion`, `reportSchemaVersion`, `format`,
`sha256`, `bytes`, `sourceCount`, `claimCount`, `annotationCount`, and
`questionIncluded`; counts reflect privacy-filtered logical content (BibTeX may
omit untitled sources). `report verify` defaults to `<in>.sha256` (or
`--sidecar`), requires the sidecar filename to match the report basename, and
exits `1` for a malformed or mismatched checksum. With `--manifest`, it also
validates `<in>.manifest.json` for schema shape, artifact digest, and byte
count; counts are shape-checked but not recomputed. `--manifest-file <path>`
selects a different manifest and implies validation. `collections backfill`
snapshots provenance for evidence references attached before migration 0015;
`--dry-run` reports the counts without writing. Exit codes: `0` success, `2` usage error, `1` runtime error.

### Retention and maintenance policy

Retention in do-sift is owner-scoped, explicit, observable, and transactionally isolated:

- **What is pruned:** Only terminal jobs (`done`/`dead`) and closed usage rows (`settled`/`expired`) older than the cutoff timestamp. With the explicit `--prune-collections` opt-in, collections archived before the cutoff are deleted together with their item references and notes in the same transaction.
- **What is NEVER pruned:** Documents, passages, embeddings, answers, requests, queued/leased jobs, active reservations, active collections, and archived collections without the opt-in are untouched. Retention is strictly operational cleanup, **not** evidence deletion. Evidence retention remains a separate deliberate decision with research provenance and reproducibility implications.
- **Accounting safety:** Cutoffs cannot cross into the current UTC day (`00:00:00.000Z`) so daily cap accounting for today is never lost.
- **Dry-run and confirmation boundary:** Without `--confirm`, the command defaults to `--dry-run`, reporting eligible candidate counts without deleting data. Deletion requires an explicit `--confirm` flag. A confirmed prune takes a pre-maintenance snapshot first (to `--backup <new-file.db>`, or beside a local database file as `<db-file>.pre-retention-<UTC timestamp>.db`) and prunes nothing if that snapshot fails. Dry-run takes no snapshot.
- **Structured audit receipts:** Emits structured receipts (owner ID, cutoff, candidate counts, deleted counts, duration, and status) without leaking prompts, credentials, or raw text. Collection counts appear as `candidate_archived_collections` / `deleted_archived_collections` and in the JSON receipt. Confirmed runs also print `backup_path` and include it as `backupPath` in the JSON receipt.
- **Archived collections are opt-in:** without `--prune-collections`, archived collections and their notes are retained even when older than the cutoff (candidate count stays `0`). With the flag, a dry run reports the count and deletes nothing; `--confirm` performs the deletion.
- **Scheduled maintenance runbook:** Maintenance must never run silently during service startup or ordinary reads. Schedule retention via cron or orchestration (e.g. daily or weekly off-peak jobs) invoking the CLI with explicit owner IDs and confirmation flags.

#### Membership change log retention (plan 024, MT-11)

The membership change log (`tenant_member_changes`) is an audit trail, so its
retention is narrower than operational cleanup:

- **Tenant-scoped, one run per tenant:** `retention prune-changes` requires an
  explicit `--tenant`; there is no global sweep, so a maintenance run cannot
  silently shorten every tenant's history at once.
- **Policy:** keep **365 days** per tenant by default
  (`DEFAULT_MEMBER_CHANGE_RETENTION_DAYS`), and never prune below a **30-day**
  floor (`MIN_MEMBER_CHANGE_RETENTION_DAYS`). The floor applies to an explicit
  `--cutoff` as well as `--retention-days`, so a maintenance run cannot reduce
  the log to the last few days.
- **Dry-run and confirmation boundary:** without `--confirm` the command
  reports the eligible candidate count and deletes nothing. Deletion requires
  `--confirm`, and the cutoff still cannot cross into the current UTC day.
- **Receipts:** the run prints `tenant_id`, `cutoff`, mode, candidate and
  deleted counts, and status — or writes the same receipt with `--out` — so
  pruning the audit log is itself recorded in the maintenance log.
- **What is never pruned:** evidence, answers, requests, jobs and usage rows
  are untouched by this command; it only deletes rows from the membership
  change log of the named tenant. Take the pre-maintenance backup first, as
  with any other retention run.

### Rate-limit ownership

The application deliberately owns **no** in-memory or distributed rate
limiter. The supported remote exposure boundary is an authenticating reverse
proxy/edge limiter in front of the single-owner service: configure limits per
client and, where available, per authenticated owner before forwarding `/api/*`
traffic. Match the raw request target exactly; do not rely on a canonicalized
path that could make an alias bypass the edge rule. The application still
enforces its per-request body cap and upstream safe-fetch/budget boundaries;
the edge owns request frequency, burst control, and read-time/body limits. Keep
the service bound to loopback behind that proxy unless an operator has
explicitly chosen a different trusted deployment boundary. Do not add a second
process-local limiter as an implicit substitute for the edge policy.

```bash
npm install
npm run build      # tsc -b tsconfig.build.json
npm run check      # full verification before starting anything
```

The packaged entrypoint is `apps/server` — run it with tsx (no build
step needed; the repo runs through tsx). Provider selection is
fail-closed: the entrypoint refuses to start without an explicit search
provider and owner allowlist, and fixture providers are labeled as
synthetic in the startup log — never a silent default.

```bash
DO_SIFT_OWNERS="me" \
DO_SIFT_SEARCH_PROVIDER=fixture \
DO_SIFT_MODEL_PROVIDER=fixture \
DO_SIFT_DEV_BYPASS=1 DO_SIFT_DEV_OWNER=me \
npx tsx apps/server/src/index.ts
# → do-sift listening on http://127.0.0.1:8080
```

| Variable                                                                  | Meaning                                                                                                                                                                                                                                                   | Default              |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| `DO_SIFT_OWNERS`                                                          | Comma-separated owner allowlist (required; seeds the owners registry)                                                                                                                                                                                     | —                    |
| `DO_SIFT_SEARCH_PROVIDER`                                                 | Search adapter: `fixture` (synthetic, offline), `wikipedia` / `marginalia` (live, terms-checked in `plans/sources.md`), or a comma-separated merged list e.g. `wikipedia,marginalia` (SRC-16 interleave + URL dedup; `fixture` never mixes with live)     | —                    |
| `DO_SIFT_MODEL_PROVIDER`                                                  | Answer model: `fixture` (synthetic, offline), `openai-compat` (live OpenAI-shaped adapter — needs the model rows below + terms pair); unset answers 501                                                                                                   | unset                |
| `DO_SIFT_EMBEDDER`                                                        | `fastembed` = hybrid retrieval (local ONNX); unset = keyword-only bm25                                                                                                                                                                                    | unset                |
| `DO_SIFT_DB_URL`                                                          | libSQL URL; local `file:` only in the entrypoint (Turso runs through the storage plugin + kernel secrets)                                                                                                                                                 | `file:do-sift.db`    |
| `DO_SIFT_DB_MIGRATIONS_DIR`                                               | Numbered migrations applied at startup                                                                                                                                                                                                                    | `migrations`         |
| `DO_SIFT_HOST` / `DO_SIFT_PORT`                                           | Bind address/port                                                                                                                                                                                                                                         | `127.0.0.1` / `8080` |
| `DO_SIFT_DEV_BYPASS` / `DO_SIFT_DEV_OWNER`                                | Loopback-only dev bypass (keep off outside dev)                                                                                                                                                                                                           | off                  |
| `DO_SIFT_OIDC_ISSUER` / `DO_SIFT_OIDC_AUDIENCE` / `DO_SIFT_OIDC_JWKS_URL` | Production RS256 verifier; set all three together (JWKS must be https). Unset: the stub refuses bearer tokens                                                                                                                                             | unset                |
| `DO_SIFT_FETCH_ALLOWLIST`                                                 | Exhaustive fetch allowlist for the site-access policy (wired with the first live search adapter)                                                                                                                                                          | unset                |
| `DO_SIFT_MODEL_BASE_URL`                                                  | Model endpoint base (with `openai-compat` only): `http://localhost:11434/v1` (Ollama-local, keyless) or `https://…` (hosted; http refused off-loopback)                                                                                                   | —                    |
| `DO_SIFT_MODEL_ID`                                                        | Provider model id (with `openai-compat` only)                                                                                                                                                                                                             | —                    |
| `DO_SIFT_MODEL_API_KEY_SECRET`                                            | NAME of the env var holding the provider key (never the key; with `openai-compat` only) — keyless when unset; startup refuses if the named var is missing/empty                                                                                           | unset                |
| `DO_SIFT_MODEL_USE_API_KEY`                                               | `1`/`true` (default): use the key when configured; `0`/`false` forces keyless even with a secret named (kill-switch)                                                                                                                                      | true                 |
| `DO_SIFT_MODEL_RESPONSE_FORMAT`                                           | `strict` (default, constrained-decoding hosts) / `best-effort` / `json`                                                                                                                                                                                   | strict               |
| `DO_SIFT_MODEL_SCHEMA_NAME`                                               | Schema name sent in `response_format`                                                                                                                                                                                                                     | grounded_answer      |
| `DO_SIFT_MODEL_TERMS_ACCEPTED_AT` / `DO_SIFT_MODEL_SOURCES_ENTRY`         | Dated terms gate (with `openai-compat` only): checked date + `plans/sources.md` entry, mirrored into plugin activation (paid hosts additionally need router gate + INV-003 grant)                                                                         | —                    |
| `DO_SIFT_SEARCH_API_KEY_SECRET`                                           | NAME of the env var holding a Marginalia API key (never the key). Unset = the verified keyless legacy endpoint; set = the keyed `api2` endpoint. Startup refuses when the named var is missing or empty (plan 038 / EXT-01)                               | unset                |
| `DO_SIFT_MODEL_PAID`                                                      | `1`/`true` asserts the model host is billable. Requires both price variables below and all four daily budget caps; the answer path goes through the model router, which refuses a paid provider without verified pricing + a dated sources entry (EXT-02) | false                |
| `DO_SIFT_MODEL_PRICE_INPUT_PER_1M`                                        | Verified input price, USD per 1M tokens, from the provider's dated `plans/sources.md` entry (required when `DO_SIFT_MODEL_PAID`)                                                                                                                          | —                    |
| `DO_SIFT_MODEL_PRICE_OUTPUT_PER_1M`                                       | Verified output price, USD per 1M tokens, from the same dated entry (required when `DO_SIFT_MODEL_PAID`)                                                                                                                                                  | —                    |
| `DO_SIFT_MODEL_MAX_COST_MICRO_USD`                                        | Per-call worst-case ceiling in micro-USD; the router prices the request's token **ceilings** (never an optimistic guess) and refuses a call that would exceed it                                                                                          | unset (no ceiling)   |
| `DO_SIFT_DAILY_MAX_INPUT_TOKENS`                                          | Per-owner UTC-day input-token cap in the usage ledger; set all four daily caps together; required when `DO_SIFT_MODEL_PAID=1`                                                                                                                             | unset                |
| `DO_SIFT_DAILY_MAX_OUTPUT_TOKENS`                                         | Per-owner UTC-day output-token cap in the usage ledger; set all four daily caps together; required when `DO_SIFT_MODEL_PAID=1`                                                                                                                            | unset                |
| `DO_SIFT_DAILY_MAX_SEARCH_CALLS`                                          | Per-owner UTC-day search-call cap in the usage ledger; set all four daily caps together; required when `DO_SIFT_MODEL_PAID=1`                                                                                                                             | unset                |
| `DO_SIFT_DAILY_MAX_FETCHES`                                               | Per-owner UTC-day fetch cap in the usage ledger; set all four daily caps together; required when `DO_SIFT_MODEL_PAID=1`                                                                                                                                   | unset                |

Migrations run automatically at startup; every allowlisted owner is
seeded into the owners registry. Research mode makes zero LLM calls by
product invariant; with no model configured, `/api/answer` answers 501
honestly instead of degrading silently.

### Live search (wikipedia)

`DO_SIFT_SEARCH_PROVIDER=wikipedia` runs the free, keyless MediaWiki
action API behind its dated terms gate (`plans/sources.md`, checked
2026-09-14). Every page fetch goes through safe-fetch (scheme/IP/
redirect/DNS-rebinding/size/time/MIME guards) with each hop checked
against the site-access policy — `DO_SIFT_FETCH_ALLOWLIST` is an
exhaustive allowlist when set, and the shipped default-deny list stays
absolute. Content is **CC BY-SA**: the evidence store preserves
attribution (source URL + title per passage); publishing derived content
would require the same license. Page content comes from the MediaWiki
plain-text extract endpoint (clean article prose — no HTML-stripping
pipeline, so template metadata cannot leak into stored passages); every
live request (search and content) carries the adapter's descriptive
User-Agent per the Wikimedia UA policy (checked 2026-09-14), and the
search adapter's single 429 retry never fires before the instructed
`Retry-After`. No
live test runs in CI — the
live shape was verified by the recorded SRC-06 spike, and offline tests
use recorded fixtures.

### Live search (marginalia, merged)

`DO_SIFT_SEARCH_PROVIDER=marginalia` runs the free, keyless legacy path
`api.marginalia.nu/public/search` behind its dated terms gate
(`plans/sources.md`, checked 2026-09-15; re-verified 2026-09-21 against
the canonical docs at `https://about.marginalia-search.com/article/api`).
Result metadata is **CC BY-NC-SA 4.0** (non-commercial research tool;
linked pages carry their own licenses); the evidence store preserves
attribution. `DO_SIFT_SEARCH_PROVIDER=wikipedia,marginalia` composes the
merged provider (SRC-16: fan-out, interleave + canonical-URL dedup);
run summaries carry per-provider `providerHealth` (SRC-17) and the bundled
UI renders it as a status line (SRC-22).

Marginalia publishes a second, keyed API on `api2.marginalia-search.com`
(`API-Key` header). It is wired but dormant: setting
`DO_SIFT_SEARCH_API_KEY_SECRET` to the NAME of an env var holding a key
switches the adapter to the keyed endpoint (the key is never in config or
logs; `plugin.json` declares both hosts and the `MARGINALIA_API_KEY`
secret). Unset — the shipped default — keeps the verified keyless legacy
path. A named-but-missing or empty key refuses startup rather than quietly
falling back to the shared `public` key, which probed 429 on 2026-09-21.
The keyed path is currently **owner-gated**: Marginalia closed its
personal-key programme as of 2026-09-21, so no key can be obtained today
(`plans/sources.md`, plan 038 EXT-G1). The adapter, manifest, tests, and
fail-closed behaviour are in place for when a key becomes available.

### Runtime defaults (RET-04 seam)

`apps/server` passes only `client/search/fetchPage/extract/model/embedder`
into `createRuntime`; answer-pool shaping stays on the designed defaults
with no env wiring: `relevanceFloor` 0.70 (SRC-11), noise-class exclusion
on (SRC-12). `DO_SIFT_EMBEDDER=fastembed` flips both sides to hybrid
(research embed-on-store + answer RRF); unset keeps byte-identical
keyword-only bm25.

### Live model (openai-compat)

`DO_SIFT_MODEL_PROVIDER=openai-compat` wires the OpenAI-shaped adapter
(`packages/plugins/plugin-model-openai-compat`): one bounded POST per
answer with `response_format` json_schema over the DraftAnswer blocks,
usage reconciled from provider counts. Key rule: if
`DO_SIFT_MODEL_API_KEY_SECRET` names an env var holding a key, it is
used (`Authorization: Bearer`); keyless when unset (Ollama-local);
`DO_SIFT_MODEL_USE_API_KEY=0` forces keyless even with a secret named.
A named-but-missing key refuses startup instead of silently going
keyless. The startup log reports key posture only (configured / disabled
/ keyless — never secret names or values).

The answer path is composed **through the model router**
(`packages/plugins/plugin-model-router`), so the two money rules are
enforced at composition rather than merely available in a plugin:

- **Paid refusal.** `DO_SIFT_MODEL_PAID=1` asserts the host is billable
  and requires `DO_SIFT_MODEL_PRICE_INPUT_PER_1M` +
  `DO_SIFT_MODEL_PRICE_OUTPUT_PER_1M` (USD per 1M tokens, from the dated
  `plans/sources.md` entry), that dated sources entry itself, and all four
  daily budget caps below. A paid provider without them is refused; a
  malformed flag or price refuses startup rather than defaulting to "free".
  Hosted paid plugins additionally face the kernel INV-003 capability grant.
- **Cost ceiling.** `DO_SIFT_MODEL_MAX_COST_MICRO_USD` bounds one call's
  worst case, priced from the request's token **ceilings** — never an
  optimistic guess. A call that would exceed it is refused before the
  network.
- **Daily budget caps.** `DO_SIFT_DAILY_MAX_INPUT_TOKENS`,
  `DO_SIFT_DAILY_MAX_OUTPUT_TOKENS`, `DO_SIFT_DAILY_MAX_SEARCH_CALLS`, and
  `DO_SIFT_DAILY_MAX_FETCHES` configure the runtime's usage ledger per owner
  per UTC day. The ledger reserves request ceilings atomically before each
  external call and settles actual usage after it, so the cap bounds spend
  across all requests in the day. Fetch reservations hold the `maxFetches`
  ceiling; research runs clamp their fetch reserve to the fetch quota that
  remains for the owner today and skip hits beyond it, so a partly used day
  can still run. A research run is refused with `budget-exhausted` when no
  fetch quota remains or another cap is reached. Settlements record every
  started fetch attempt, including attempts that fail. A reservation that
  outlives its deadline stops holding cap room,
  but a slow call that finishes later still settles its actual usage; expiry
  never drops usage from the ledger. All four values must be set together as
  non-negative integers; partial or malformed values refuse startup. A paid
  model (`DO_SIFT_MODEL_PAID=1`) requires all four caps. When a cap is reached,
  `/api/answer` returns an evidence-only answer with
  `degradationReason: "budget-exhausted"` (HTTP 200) and makes no model call;
  `/api/research` ends its stream with a `budget-exhausted` error event and
  makes no search or fetch call.

Only an owner may enable a paid provider and spend money: AGENTS.md lists
"enabling or spending on paid APIs; anything billable" as an approval
boundary, and plan 038 records that item as owner-gated (EXT-G2).

### Synthesis call log (EXT-03)

Every synthesis attempt leaves one row in the `synthesis_calls` table
(migration `0013`): tenant, owner, provider, model, estimated-vs-reported
tokens, the price in integer micro-USD, outcome (`completed` / `failed`),
failure kind, and the request/answer ids. The row is written after the
usage ledger settles, from the runtime's own tenant binding, with the
price the router verified — so the recorded cost is the cost the gate
enforced, not a second guess. Writing is best-effort: a logging failure
never loses an answer that was already produced and settled. Free/loopback
providers record zero cost and are still logged, so the audit trail has no
silent gaps.

Query it per owner with `SynthesisCallLogService.list(ownerId)`; daily
spend totals come from `totalCostMicroUsdForDay(ownerId, "YYYY-MM-DD")`.
Costs round **up** per call so a stored cost never understates the price.

### Container

The image's CMD is the service entrypoint. Use `/healthz` for liveness and
`/readyz` for readiness (which checks the storage connection). The build-time
offline eval suite is unchanged. Note: the tagged v0.1.0 image predates the
entrypoint — its CMD still runs the offline suite; the service CMD ships with
the next image build. The fail-closed env is not defaulted, so provide
configuration explicitly:

```bash
# Smoke-only: the image's OIDC verifier is still a stub, so this container
# accepts no unauthenticated owner calls. Do not treat this as a usable remote
# deployment; configure a real verifier or an authenticating proxy first.
docker run -p 127.0.0.1:8080:8080 \
  -e DO_SIFT_OWNERS="me" -e DO_SIFT_SEARCH_PROVIDER=fixture \
  -e DO_SIFT_MODEL_PROVIDER=fixture \
  -e DO_SIFT_DEV_BYPASS=0 \
  do-sift:dev
```

The image binds `0.0.0.0` inside the container namespace (publish
selectively with `-p`); the server itself still has no TLS or rate
limiting. A reverse proxy must provide TLS, authentication, rate limits, and
raw-path/body/read-time controls; the dev bypass is refused on a non-loopback
bind.

### Research workspaces (collections, issue #168)

Migration `0014_collections.sql` adds `collections`, `collection_items`, and
`collection_notes`. They are **metadata**: a collection references existing
research-run and evidence ids and never copies page text, passages, or
answers. Every row carries `(tenant_id, owner_id)`; triggers reject an item or
note whose collection belongs to another scope.

Backup/restore: collections are included in the normal libSQL backup
(`backup create --out <new-file.db>`, `npm run backup -- --out <new-file.db>`,
or Turso snapshots). Restoring an older backup loses
collections created after it but never loses the referenced evidence. Dropping
the three tables is a safe rollback: nothing else references them.

Notes are user-authored metadata. They are not evidence, are never rendered as
source text, and must never be packed into a model prompt as a source.

### Production reverse-proxy profile (OPS-10)

The reference profile is `deploy/caddy/Caddyfile`. It terminates TLS, requires
an `Authorization` header on owner routes, applies a per-client rate limit to
`/api/*` and `/metrics`, caps request bodies at 8 KiB, refuses unknown routes,
and sets `X-Content-Type-Options: nosniff`. It upstreams to `127.0.0.1:8080`,
so keep do-sift bound to loopback.

Stock Caddy has no rate limiter. Build one with the module:

```bash
xcaddy build --with github.com/mholt/caddy-ratelimit
```

Runbook:

1. Start do-sift on loopback (`DO_SIFT_HOST=127.0.0.1`, dev bypass off, real
   owner allowlist and providers).
2. Local smoke: `DO_SIFT_DOMAIN=localhost caddy run --config deploy/caddy/Caddyfile`.
   Production: set `DO_SIFT_DOMAIN` to the public hostname and remove
   `tls internal` so Caddy obtains a certificate.
3. Check `https://<host>/readyz` returns 200 and `/healthz` is reachable only
   from private ranges.
4. Verify the edge: an unauthenticated `/api/research` returns 401, an oversize
   body returns 413, and a burst above 30 requests per minute returns 429.

Public-domain smoke checklist (run after step 2 with the real hostname; `H` is
the host, `T` is a live OIDC token):

- [ ] TLS: `curl -sI https://H/healthz` returns a valid certificate (no `-k`).
- [ ] HTTP redirect: `curl -sI http://H/healthz` returns 308 to HTTPS.
- [ ] Readiness: `curl -s -o /dev/null -w '%{http_code}' https://H/readyz` prints `200`.
- [ ] Auth gate: `curl -s -o /dev/null -w '%{http_code}' -X POST https://H/api/research` prints `401`.
- [ ] Valid token: the same call with `-H "Authorization: Bearer $T"` prints `200`.
- [ ] Body limit: a 9 KiB JSON body returns `413` at the edge.
- [ ] Path refusal: `https://H/api/../healthz` and `https://H/%2e%2e/healthz` return `404`.
- [ ] Rate limit: 35 authenticated requests in one minute include at least one `429`.
- [ ] Public IP check: a request from a non-private IP to `/healthz` returns `403`.
- [ ] Caddy logs contain no error-level lines during the run.

Record the date, the host, and each status code in the plan 014 OPS-10 evidence.

Limits of this profile: the edge checks only that an `Authorization` header is
present. The app still verifies the token, so a real OIDC verifier remains
required before any remote exposure. Caddy normalizes some raw paths, so `//`
and `%5c` variants are refused only by the matcher on the original URI; check
that matcher again after any Caddy upgrade.

## Backups and Maintenance Runbook

The database is one file (local mode) — snapshot it with `backup create` (the
CLI command wrapping `backupToFile` in packages/storage, which uses
`VACUUM INTO` for a consistent, portable snapshot), or with
`npm run backup -- --out <new-file.db>`:

```bash
npx tsx apps/cli/src/index.ts backup create --out do-sift-backup.db --db file:do-sift.db
```

- **Local filesystem requirements:** `backupToFile` stages the snapshot in a
  private `.do-sift-backup-*` directory beside the destination, then publishes
  it with an atomic no-replace hard link. The destination directory must exist
  and be writable, and the destination filesystem must support hard links on
  the same volume (for example NTFS, APFS, ext4, xfs, btrfs, or tmpfs).
  FAT/exFAT and some network shares cannot provide the guarantee: the call
  fails explicitly and leaves no final file. Existing destinations (populated
  or zero-byte) are never replaced.
- **Cadence:** before every deploy, migration, or retention maintenance run, plus a daily snapshot.
- **Backup-before-maintenance:** `retention prune --confirm` takes a fresh pre-maintenance snapshot automatically before deleting rows (to `--backup <new-file.db>`, or beside a local database file as `<db-file>.pre-retention-<UTC timestamp>.db`) and prunes nothing if the snapshot fails. For other destructive maintenance, take a snapshot with `backup create --out <new-file.db>` first.
- **Restore rehearsal:** open the snapshot (`openRestore`) — restore _is_ opening a file. `verifyRestore` proves the copy matches (row counts + owners registry). The rehearsal lives in packages/storage/test/backup.test.ts.
- **Failure recovery:** If a maintenance run fails or encounters an unhandled error, the transaction automatically rolls back. In the event of process crash or disk failure during maintenance, restore from the pre-maintenance snapshot by replacing the database file with the verified backup copy.
- **Turso:** the local procedure does not apply remotely; use
  `turso db dump` or platform snapshots (documented, not yet executed —
  gated on the live database).

## Storage boundaries and analytics deployment (ADR 0013)

libSQL/SQLite is the sole operational source of truth
([ADR 0013](./decisions/0013-analytical-storage-boundary.md)). If you deploy
the optional offline analytics package (`packages/analytics`, which owns the
everywhere-except-root `@duckdb/node-api` dependency), these constraints
apply:

- **Concurrency model (re-checked against the official DuckDB docs on
  2026-11-18):** an in-process read/write DuckDB file has exactly one writer
  process. Multiple processes may open the same file only with
  `access_mode = 'READ_ONLY'`. Never share one writable DuckDB file across
  service processes.
- **Supported topology:** analytics runs offline — a scheduled job or a
  human-invoked CLI on the same host as the operational database — reading a
  versioned snapshot or an explicitly bounded read-only export. It never
  opens the live operational database for writing and is never reachable from
  search or answer execution.
- **Client-server DuckDB (Quack remote protocol, DuckLake) would be a new
  architectural decision**, not a configuration change; it is a non-goal in
  ADR 0013.

The application builds, tests, and deploys with the analytics package absent.

## Verification before handoff

`npm run check` runs the full pipeline (format, lint, typecheck, policy,
skills, tests, evals). The dev-signal harness (plan 008) records receipts
per run — cite `.do-harness/evidence.verification.json` rather than memory.

## Known limits (pre-alpha)

- Single owner by default. Tenant-scoped storage, providers, and grants
  exist (issue #120, plan 024), but HTTP composition is one runtime per
  process: a shared instance needs one process per tenant behind the proxy
  until a per-principal runtime resolver lands. Plan 000's no-public-multiuser
  non-goal still applies to the shipped entrypoint.
- No TLS, no rate limiting in the server itself (reverse proxy duty). The
  packaged entrypoint's OIDC verifier is still a stub; remote exposure also
  requires proxy authentication or a real verifier, and the dev bypass is
  refused on non-loopback binds.
- Live search (Wikipedia, Marginalia, merged) exists behind dated terms gates; the live
  model path (`openai-compat`) is wired but unwired by default — first live use needs its
  terms pair plus, for billable-capable hosts, the router gate + INV-003 grant (no
  credentials exist in this environment). Extraction is a block heuristic after host
  HTML→text preprocessing — no DOM parsing (SRC-03 scope). Daily budget caps
  are env-wirable per owner per UTC day and are required when
  `DO_SIFT_MODEL_PAID=1`; the fixture/live-search posture makes no billable
  calls.
- Remote Turso behavior (DDL-in-transaction parity) is tested locally only
  until the sources.md activation gate.
