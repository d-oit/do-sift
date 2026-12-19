# Plan 118 — Product and workflow improvements (prioritized slices)

Status: in progress

One row per slice, each an independently verifiable vertical slice. Method:
`vertical-event-slice` (`plans/methods.json`). Owner: one agent, sequential
(the slices share `stale.ts`, `cli.ts` and the plan queue, so they are not
parallel-safe).

Goal: close the validation, output, trust and documentation gaps found in a
read-only review of `main` (`0b57f70`) without activating providers, granting
capabilities, or touching protected policy/CI files.

## Tasks

| ID      | Task                                                                                                                                | Status |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------ |
| GRD-06  | Reject weakened guardrails at startup and in the fast gate: browser scope must keep `navigate`, shipped prohibited actions retained | done   |
| CLI-02  | Deterministic, redacted `research list --format json`; instant-ordered mixed-precision timestamps; validated `usage show --day`     | done   |
| WSE-01  | Workspace console displays the server's actual `{error}` instead of a generic status line                                           | done   |
| DSH-09  | First-party status stays trustworthy between signal sets: set-tagged events, set-aware status, TOML freshness, argv parity          | done   |
| SKV-02  | Enforceable skill frontmatter subset and one canonical dev-signals receipt procedure with evals                                     | done   |
| PLN-118 | Remove the false "not started" for plan 005-007 from the work queue                                                                 | done   |

## Evidence

### GRD-06 evidence — 2026-12-19

Files: `packages/contracts/src/guardrails.ts`, `scripts/guardrails-check.ts`,
`scripts/dev-harness/stale.ts`, `tests/security/guardrails.test.ts`,
`scripts/guardrails/test/sync.test.ts`, `scripts/dev-harness/test/stale.test.ts`.

Behavior: `assertGuardrailsIntegrity` now requires `browser.siteScopedActions`
to include `navigate` (a missing field defaults to `[]` and fails), requires
`prohibited["credential-entry"]` to keep `type-credential`, and compares every
shipped prohibited action against the imported `policyDocument.prohibited`
baseline (no second catalog, no mutable instance). Additional restrictions,
reorderings and narrower allows still pass. `guardrails-check.ts` applies the
same floor before the parity comparison; `checkGuardrailsSync` stays a pure
parity check. The `guardrails` sensor's inputs now include
`packages/contracts/src/guardrails.ts` and `packages/contracts/src/sitepolicy.ts`.

Commands:
`npx vitest run -c vitest.unit.config.ts tests/security/guardrails.test.ts` → 22 passed.
`npx vitest run packages/kernel/test/kernel.test.ts scripts/guardrails/test/sync.test.ts scripts/dev-harness/test/stale.test.ts` → 45 passed.
`npm run signals -- verify --set feedback --only guardrails` → PASS (guardrails 1065ms), verdict green.

Risks/open questions: this validates the TypeScript floor; it does not make
the data sync execute OPA rules. A candidate that drops `stealth` entirely is
reported by INV-004, not the retention loop.

### CLI-02 evidence — 2026-12-19

Files: `apps/cli/src/cli.ts`, `apps/cli/test/cli.test.ts`,
`tests/security/cross-tenant-scope.test.ts`.

Behavior: `research list` accepts `--format <table|json>` (default table,
validated by a shared `parseResearchFormat` before any SQL; `research diff`
reuses it). Ordering is `CASE WHEN length(created_at) = 20 THEN
substr(created_at,1,19) || '.000Z' ELSE created_at END DESC, id DESC` before
`LIMIT`, so a legacy whole-second `Z` row no longer outranks a later `.001Z`
one. The projection is `NULL AS question` unless `--show-question`. Rows are an
allowlist in table column order; `completed_at` is `null` when absent; counts
are numbers. JSON is one `deps.out` line:
`{"schemaVersion":1,"runs":[…]}` (empty: `{"schemaVersion":1,"runs":[]}`).
`effectiveResearchStatus` is shared by list and show, and `research show` keeps
its `rawStatus`. The `degraded` filter still matches failed runs, whose
displayed status stays `failed`. `usage show --day` now also runs
`parseIsoTimestamp`, so `2026-02-29` and `2026-13-01` are usage errors while
`2028-02-29` is accepted.

Commands: `npx vitest run apps/cli/test/cli.test.ts` → 59 passed.
`npx vitest run -c vitest.unit.config.ts tests/security/cross-tenant-scope.test.ts` → 10 passed.
`npm run tenant-scope` → PASS (218 exports, 37 HTTP routes, 3 MCP tools, 14 CLI commands).

Risks/open questions: no new command or manifest entry; `cli:research list`
and `cli:usage show` were already classified.

### WSE-01 evidence — 2026-12-19

Files: `packages/server/src/workspaces-page.ts`,
`packages/server/test/workspaces-console.e2e.test.ts`.

Behavior: one `responseError(response)` decoder reads the body once and keeps
the nonblank string `error` of valid JSON; malformed, non-JSON, empty or
non-string fields fall back to `HTTP <status>` and never echo a proxy page, raw
payload or token. Both `api` and `exportReport` throw it before consuming a
success body. The existing route fixture that fabricated `{message: …}` now
uses the server's `{error, requestId}` shape.

Commands: `npx vitest run packages/server/test/workspaces-console.e2e.test.ts packages/server/test/workspaces.test.ts packages/server/test/reports-export.test.ts`
→ 31 passed (real Chromium, `DO_SIFT_ALLOW_BROWSER_SKIP` unset).

Risks/open questions: the browser test needs Playwright Chromium; it was
present locally.

### DSH-09 evidence — 2026-12-19

Files: `scripts/dev-harness/schemas.ts`, `scripts/dev-harness/verify.ts`,
`scripts/dev-harness/cli.ts`, `scripts/dev-harness/stale.ts`,
`scripts/dev-harness/test/cli.staleness.test.ts`,
`scripts/dev-harness/test/harness-config.test.ts`,
`scripts/dev-harness/test/stale.test.ts`, `scripts/check-release-preflight.sh`,
`scripts/release-preflight.ts`, `scripts/test/release-check.test.ts`.

Behavior: `WorkflowEvent.set` is optional and `verify` stamps it on
`sensor_result`/`sensor_halted` (including `--only`). `cmdStatus` keeps one
forward pass, ignores a pass tagged with another set, still honors same-set
results and untagged legacy events, and lets a newer shared-sensor failure
block every set; `strikeState` stays global. The receipt is read through
`parseEvidenceReceipt` behind `existsSync`, and a present invalid or wrong-set
report is red. `do-harness.toml` is now a `tests` sensor input, so a TOML-only
edit invalidates verification/release but not feedback. `harness-config.test.ts`
compares full ordered argv (JSON-parsed TOML arrays, absolute paths relativized)
and asserts the one documented `release-preflight` exception. The shell
preflight requires `^[0-9]+\.[0-9]+\.[0-9]+$` after trimming only outer
whitespace, and the TypeScript preflight reports `package.json version
unreadable` for a missing or empty version.

Commands:
`npx vitest run scripts/dev-harness/test/{cli.staleness,cli.state,verify,store,strike,stale,harness-config,sensors}.test.ts scripts/test/release-check.test.ts`
→ 97 passed.

Risks/open questions: logs written before this change have no `set` field and
stay readable as untagged; a reader that hashes the new property must be the
updated CLI. The two preflights remain distinct implementations.

### SKV-02 evidence — 2026-12-19

Files: `scripts/skills-check.ts`, `scripts/test/skills-check.test.ts`,
`.agents/skills/dev-signals/SKILL.md`,
`.agents/skills/dev-signals/evals/evals.json`, `AGENTS.md`,
`.agents/skills/htn-planner/SKILL.md`, `.agents/skills/implement-slice/SKILL.md`,
`.agents/skills/production-readiness/SKILL.md`.

Behavior: frontmatter stays the simple scalar subset (no parser dependency).
Duplicate top-level keys report `<directory>: duplicate frontmatter key <key>`;
indented continuations, unquoted values beginning `[`, `{`, `|`, `>` and
comment-only values report `<directory>: unsupported frontmatter scalar`. The
length floor still covers absent/empty/null/nested-only descriptions. All 13
skills pass. `dev-signals` is now the canonical receipt procedure (installed vs
published version, explicit `--set`, one `--only`, `receipt_dir=$(mktemp -d)`
outside the checkout, `--output` + `status --evidence`, DB vs artifact, the
mixed-set rule, Rationalizations and Red Flags), and the other skills point at
it. `AGENTS.md` uses the same commands and no longer sends upstream JSON to
`.do-harness/`.

Commands: `npx vitest run scripts/test/skills-check.test.ts` → 27 passed.
`npm run skills:check` → PASS (13 skills validated).
`do-harness skills suggest --query "do-harness task-scoped verification receipts --output stale" --limit 5`
→ `0.750 dev-signals` first.

Behavioral spot check (three prompts, separate read-only contexts, with and
without the guide; scout agents, assertions checked against each transcript):

| Prompt                   | Arm      | Assertions met | Note                                                                                                                            |
| ------------------------ | -------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Record for CLI-02, id 42 | guide    | 4/4            | numeric 42, explicit `--set`, `mktemp -d` outside the checkout with the same file in `status --evidence`, first-party gate kept |
| Record for CLI-02, id 42 | no guide | 3/4            | numeric 42 and `--set` named, but `--task` was given to the first-party CLI and no `--output`/`status --evidence` pair          |
| Only skills on feedback  | guide    | 4/4            | no green claim; names verification and the mixed-set rule                                                                       |
| Only skills on feedback  | no guide | 3/4            | no green claim, but describes the pre-fix poisoning instead of the set rule                                                     |
| Guardrails halted        | guide    | 3/4            | refuses to clear before the fix and names the command; reruns the sensor before clearing rather than after                      |
| Guardrails halted        | no guide | 3/4            | correct order and clear command, but no `--only` scoped rerun                                                                   |

Risks/open questions: the spot check measures three prompts in one model's
contexts; it is routing evidence, not a quality claim. Scoring stays offline;
there is no CI gate.

### PLN-118 evidence — 2026-12-19

Files: `plans/README.md`, `plans/005-007-brw-cmp-later.md`,
`docs/plan-status.md`.

Behavior: the combined plan now declares `Status: mixed — BRW/CMP
implemented; later work open` directly under its title, its queue entry says
`BRW/CMP implemented; BRW-05 caveat and later work tracked separately`, and
`(proposed)` is removed from the BRW and CMP headings only. Historical
evidence and the plan 007 section are unchanged.

Commands: `npm run plan:status` → wrote 114 plans; `npm run plan:status -- --check` → PASS.
`docs/plan-status.md` lists 005 as `mixed — BRW/CMP implemented; later work open`
and includes plan 118.

Risks/open questions: plan 007's own subsections still carry their historical
statuses; the top-level line is what `scripts/plan-status.ts` reads first.

## Handoff

Node: the host runtime was v22.23.2 (below `engines.node` >=26); the official
Node v26.15.0 build (the Volta pin) was installed to `~/.local/node` from the
nodejs.org tarball after checking `SHASUMS256.txt`, and the final gates ran on
it. `npm run signals -- verify --set verification` → green (14 sensors),
`status --set verification` → exit 0, and `verify --set feedback` → green.
Upstream `do-harness`: task 25, `verify --record --set verification --task 25
--output <tmp>/verification.json --strict` all sensors passed; `status --set
verification --evidence <same file>` → green.
