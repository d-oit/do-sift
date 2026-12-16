# sources.md — dated records of commercial limits and terms

Every provider activation gate requires a fresh, dated entry. Facts expire;
re-verify before relying on an entry older than 90 days.

## Storage

### Turso (turso.tech) — checked 2026-09-06 (via pricing page fetch)

- Free plan: 100 databases, 5 GB storage, 500 M row reads/mo, 10 M row writes/mo, 3 GB sync/mo.
- Paid lowest tier $4.99/mo: unlimited DBs, 9 GB, 2.5 B reads, 25 M writes.
- Caveat: page did not separately break out libSQL vs newer Turso engine.
  **Activation gate:** confirm the provisioned database type is libSQL and
  that FTS5 + libsql_vector_idx behave as documented before first migration.

## Search providers

### Wikipedia (MediaWiki action API, en.wikipedia.org) — checked 2026-09-14 (live spike fetches)

- **Free and keyless**: `https://en.wikipedia.org/w/api.php?action=query&list=search`
  needs no credentials; no billing risk (no key exists to leak into paid use).
- **Result metadata**: `query.search[]` items carry `title`, `pageid`,
  `snippet` (HTML — must be stripped before storage/display), and
  `timestamp` (ISO last-edit). Hit URL is constructed:
  `https://en.wikipedia.org/wiki/<Title_with_underscores>`.
- **Content storage rights**: Wikipedia text is Creative Commons
  Attribution-ShareAlike (plus GFDL) — verified live this date from
  `en.wikipedia.org/wiki/Wikipedia:Copyrights` and
  `foundation.wikimedia.org/wiki/Policy:Terms_of_Use`. Storing excerpts in
  the owner-scoped evidence store preserves attribution (source URL +
  title per passage) and is private reuse; any future _publishing_ of
  derived content must carry the same license. Verified date recorded per
  the 90-day re-check rule.
- **Politeness envelope**: descriptive, contactable User-Agent required per API
  etiquette (`do-sift/<version> (research-with-receipts engine; +https://github.com/d-oit/do-sift)`,
  re-verified live 2026-10-30); serialize requests; spike observed `retry-after=3` and
  `x-envoy-ratelimited=true` on a 200 response — adapters must honor
  `Retry-After` when present and back off on 429, never retry hot.
- **Companion fetch**: `https://en.wikipedia.org/api/rest_v1/page/html/<Title>`
  returns clean HTML (`text/html; charset=utf-8; profile=…HTML/2.8.0`;
  274 KB observed) — the sanctioned page-content path. **Addendum
  2026-09-14 (SRC-07):** live page content now uses the same action API's
  plain-text extract endpoint (`prop=extracts&explaintext=1`) — same
  host, same terms, no HTML-stripping pipeline (QUAL run-001 finding F1
  showed template JSON leaking through HTML stripping). **Addendum
  2026-09-14 (SRC-08, official extension source + live checks):**
  `explaintext` full-page extracts render every h1–h6 as a standalone
  `== Title ==` line (host pre-pass strips these); raw TeX arrives as
  whitespace-indented `{\displaystyle…}` lines; citation markers do not
  occur on enwiki (T197266 was eswiki); T208132/T201946 newline quirks
  remain open with no planned fix. `formatversion=2` is officially
  recommended (JSON shape only — array `query.pages`) — pending adoption.
- **Activation**: approved for SRC-06 (free, keyless, terms recorded).
  Model/search providers below remain the template for any future entry.

### Marginalia Search (marginalia.nu) — checked 2026-09-15 (live probe fetches, spike evidence in plans/003-004-src-ans.md SRC-15); docs canonical URL re-verified 2026-09-21 as https://about.marginalia-search.com/article/api (updated 2025-12-08, same content as the old api.marginalia.nu index page)

- **Free and keyless on the verified endpoint**: `https://api.marginalia.nu/public/search/<url-encoded query>`
  returned 200 JSON on 5 live probes this date (legacy public path; no credentials, no billing risk).
- **Response shape (verified live)**: envelope `{license, page, pages, query, results[]}`; result items carry
  `url`, `title`, `description` (plain text, may be truncated with `...`), `quality` (float),
  `format` (e.g. `html`), `resultsFromDomain` (int), `details`. Rank = array order (no explicit rank field).
- **License**: response metadata is **CC-BY-NC-SA 4.0** (stated in every response and on the API index page).
  Non-commercial constraint applies to the result METADATA; linked/target pages carry their own licenses.
  Storing excerpts in the owner-scoped private evidence store with source attribution preserved is within the
  recorded terms for this non-commercial research tool; any future commercial deployment must re-verify
  (a paid/metered commercial key exists for that case — see below).
- **The newer documented API**: api2.marginalia-search.com (canonical docs https://about.marginalia-search.com/article/api, updated 2025-12-08) uses an
  `API-Key` header. The shared literal key `public` is sanctioned for experimentation with no email and no secret
  (same as the legacy path embedding `/public/` in the URL) but is quota-crippled in practice —
  live probe this date returned 429 `Daily Limit Exceeded` / `QPM Limit Exceeded`. A personal key only raises
  quota / enables custom filters: free non-commercial personal keys require EMAIL (contact@marginalia-search.com) —
  owner follow-up, not automatable. The self-hosted engine repo (github.com/MarginaliaSearch/MarginaliaSearch, AGPL,
  docs at docs.marginalia.nu) has no key concept at all — keys exist only on the hosted API service. The adapter therefore
  targets the verified legacy endpoint; api2 was spiked with the literal `public` key (no secret)
  below. Update 2026-09-21: a personal api2 key is CLOSED (owner could not obtain one) —
  api2 migration is off the table; the legacy endpoint is the supported path until
  Marginalia reopens keys, at which point re-probe before any migration design.
- **Addendum 2026-09-21 (api2 spike, literal `public` key, 2 polite sequential probes):** legacy
  `api.marginalia.nu/public/search/tallest%20mountain%20on%20Earth?count=3` → 200 in 0.28 s,
  envelope `{license: CC-BY-NC-SA 4.0, page, pages: 11, query, results[]}` with the R-16 value intact
  (ecuador-travel-guide tallest-mountain pages + the QUAL run-015 blogspot Everest hit);
  `api2.marginalia-search.com/search?query=...&count=3` with `API-Key: public` → 429 `Daily Limit Exceeded`
  (`text/plain`, 20 bytes, 0.13 s). No email or secret was used or needed for either probe. Decision: stay on the
  legacy endpoint; api2 migration is CLOSED with it (owner could not obtain a personal key
  as of 2026-09-21) — do not migrate to api2 on the shared key and do not plan around
  a personal key unless Marginalia reopens access.
- **Error envelope**: transient failures arrive as HTML status pages (observed `504 Gateway Time-out` nginx, twice
  under rapid probing) — adapters must treat non-JSON/non-200 as a typed error with bounded retry, never hot.
- **Rate limits**: not numerically documented for the legacy public path; aggressive under bursts (observed 504s
  at ~1 req/1.5s). Serialize + pace requests; send descriptive contactable User-Agent; honor Retry-After when present.
- **Recall value (why this entry exists)**: for the R-16 class question `What is the tallest mountain on Earth?` the
  MediaWiki search API never surfaces Mount Everest (top-20, all query shapes — 2026-09-15 spike); Marginalia's
  public API returns Everest-class pages at ranks 1-5 for the SAME raw question (live-verified this date), and
  ranks en.wikipedia.org/wiki/Tallest_mountain at 7. This is the R-16 structural lever.
- **Activation**: approved for SRC-15 (free, keyless on the verified endpoint, terms recorded this date).
- **Addendum 2026-11-03 (plan 038, EXT-01 — keyed api2 wired, still no key):** docs
  re-fetched this date (`https://about.marginalia-search.com/article/api/`, page
  still dated 2025-12-08): api2 takes `API-Key` on every request, offers free
  non-commercial keys by email, paid non-commercial keys, and metered commercial
  keys; the literal `public` key still exists and is still documented as rate
  limited. The adapter now SUPPORTS the keyed path behind
  `config.apiKeySecret` (secret NAME only, resolved through the kernel secret
  service; manifest declares `api2.marginalia-search.com` + `MARGINALIA_API_KEY`).
  Default remains the verified legacy keyless endpoint. **The personal-key
  programme was still closed as of 2026-09-21** (owner could not obtain one), so
  the keyed path is owner-gated — no key exists to activate it
  (plan 038 EXT-G1). Re-probe and record a new dated entry here before any
  deployment turns it on. No live call, no key, and no spend were used this date.

## Model providers

None activated. Same gate as search; additionally record price per 1M
input/output tokens and usage-reporting availability.

### OpenRouter (openrouter.ai) — checked 2026-12-16 (official pricing API + web; approved for the #221 live re-measure ONLY)

- **Status:** approved for issue #221's single live re-measure run (owner approval 2026-11-29, recorded in issue #221 thread); NOT activated in any server/deployment config — `apps/server` model selection stays `fixture`-or-unset.
- **Endpoint:** OpenAI-compatible `https://openrouter.ai/api/v1` (`POST /chat/completions`); `plugin-model-openai-compat` strict `response_format` json_schema is supported by the chosen model.
- **Model:** `openai/gpt-oss-20b` (128K context) — **$0.030/M input, $0.130/M output** (authoritative: OpenRouter pricing API `GET /api/v1/models`, re-checked 2026-12-16 — down from $0.075/$0.30 on 2026-11-29; `response_format` + `structured_outputs` still in `supported_parameters`). Estimated run cost: 9 synthesis calls, well under 100K tokens total → well under $0.01.
- **Terms (re-checked 2026-12-16, official docs — openrouter.ai, terms updated July 2026):** prompts/completions are NOT used for training by default; both logging opt-ins ("Private Input & Output Logging" and "Use of Inputs/Outputs", the latter a 1% discount) exist and must stay NOT enabled for this account/run (dashboard defaults are off; account-side state not verifiable via API — owner confirms). Key is billing-capable → `paid` capability + owner approval recorded 2026-11-29 (user "go" in session; issue #221). Usage reported in-response (`prompt_tokens`/`completion_tokens`, `estimated: false` path).
- **Credential status (re-checked 2026-12-16):** the environment's `OPENROUTER_API_KEY` is **still invalid** (`GET /api/v1/key` → 401 "User not found") — unchanged from 2026-11-29. A working key from the owner is the remaining blocker for the run; no spend-capable call has been attempted (zero spend to date).
- **Dry-run readiness (2026-12-16):** `npm run eval:live -- --mock-provider --opt-in --owner-approval --terms-accepted-at 2026-12-16 --sources-entry "Model providers"` (zero-cost mock path, artifact to /tmp per plan 074 LQ-03) → exit 0; runner logic and versioned-artifact generation verified without spend. Result summary recorded in the plan/PR, not committed as a repo artifact.
- **Mistral direct REJECTED for this run (checked 2026-11-29):** Mistral's API requires business accounts since 2026-08 (personal accounts lost API/Studio access per the 2026-08 ToS change); the available `MISTRAL_API_KEY` additionally returned **402 "API budget exhausted"** (code 2303), so it is unusable regardless of account type. Official: legal.mistral.ai/terms, docs.mistral.ai/inference/pricing.

### Candidate (NOT activated) — OpenAI-compatible adapter slice, checked 2026-09-21 (offline docs + code, no live calls, no keys, no spend)

- **What exists:** `packages/plugins/plugin-model-openai-compat` (new, kind `model`, zero
  capabilities): one generic adapter mapping `SynthesisRequest` to a single
  `POST {baseURL}/chat/completions` with `response_format` json_schema over the
  `DraftAnswer` blocks shape (closed schema, strict-compatible), `temperature: 0`,
  `stream: false`, `max_tokens` = request output ceiling, never a `tools` field (ADR 0006),
  never a retry (a call may be billable — 429 surfaces typed). Usage reconciles provider
  `prompt_tokens`/`completion_tokens` (`estimated: false`) with the contract estimator as
  fallback (`estimated: true`). Key (when needed) arrives host-side via deps, never config.
  17 offline tests (recorded envelopes, injected fetch); `apps/server` config UNCHANGED
  (still `fixture`-or-unset) so nothing live can select it.
- **Terms surveyed (official docs, this date):**
  - Ollama local (`https://docs.ollama.com/api`, `/api/chat.md`,
    `/capabilities/structured-outputs.md`, `/api/usage.md`): `http://localhost:11434/api`
    (+ OpenAI-compat `/v1`), no key, price 0, local `format` schema + usage counts supported;
    cloud Ollama does NOT support structured outputs. Weights/GB + RAM per chosen model;
    MIT runner, per-model licenses. Localhost bypasses safe-fetch by design (guards refuse
    loopback) — direct loopback fetch, host-internal.
  - Groq (`https://console.groq.com/docs/overview`, `/docs/structured-outputs`,
    `/docs/rate-limits`): OpenAI-compat `https://api.groq.com/openai/v1`, keyed, strict
    constrained decoding on `openai/gpt-oss-20b/120b`, zod-supported, 429 + `retry-after`
    headers; free plan exists (oss-20b: 30 RPM / 1K RPD / 8K TPM) but a key is billing-capable
    → `paid` + grant + spend limits + verified pricing before any use.
  - Gemini (`https://ai.google.dev/gemini-api/docs/structured-output`,
    `/gemini-api/docs/pricing`): schema + zod supported, free tier free tokens — REJECTED as
    first adapter: free-tier content is used to improve Google's products (private
    owner-scoped evidence must not train third-party models); paid tier (e.g. 3.1 Flash-Lite
    $0.25/1M in, $1.50/1M out) removes that term but needs money + grant.
- **Activation gate (not met):** owner picks the model (Ollama-local recommended first:
  $0, private, no grant; Groq second), then a follow-up slice wires config + dated entry
  with per-1M pricing + `review-security` (R-12 live exposure) + QUAL re-measure.
- **Addendum 2026-11-03 (plan 038, EXT-02 — price opt-in wired; still NOT activated):**
  the answer path in `apps/server` now composes `plugin-model-router`, so the two money
  rules are enforced at composition: `DO_SIFT_MODEL_PAID=1` requires verified
  `DO_SIFT_MODEL_PRICE_INPUT_PER_1M` / `DO_SIFT_MODEL_PRICE_OUTPUT_PER_1M` (from a dated
  entry in THIS file) plus the dated sources reference, and
  `DO_SIFT_MODEL_MAX_COST_MICRO_USD` caps one call's worst case priced from the request's
  token ceilings. No provider is activated by this change: the env defaults to free, no
  live model selector is set in any deployment, and hosted paid hosts still need the
  kernel INV-003 grant. **Enabling a paid provider remains an owner approval boundary
  and is owner-gated here (plan 038 EXT-G2)** — the price numbers above are surveyed
  candidates, not an activation, and no call was made or billed this date.

## Hosting references (not commitments)

- Oracle Cloud Always Free: official docs (checked 2026-09-06) state
  1,500 OCPU-h + 9,000 GB-h/mo ≈ 2 OCPU/12 GB ARM, 200 GB block storage,
  idle-reclaim and capacity caveats. No uptime guarantee.
- Fly.io: no recurring free compute tier for new users (checked 2026-09-06).
- Paid small VPS is the predictable fallback; verify current prices at need.
