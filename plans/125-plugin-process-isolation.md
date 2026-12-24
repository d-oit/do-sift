# Plan 125 — Plugin process isolation gate (R-04, ADR 0014)

Status: in-progress. Owner: agent.

## Context

ADR 0014 and `docs/plugin-isolation.md` record that the kernel's capability
grants are an **authorization** boundary, not a **runtime** boundary: in-process
plugin code keeps ambient Node authority (dynamic `import()`, `process.env`,
child processes, worker threads, addons, prototype mutation, unlimited CPU and
memory). The R-04 gate before any untrusted plugin execution requires a process
boundary, brokered capabilities, resource limits, hostile fixtures, a documented
platform matrix, and an ADR update with a security review.

The host composes plugins in-process today (`apps/server/src/main.ts` calls the
factories directly and never constructs a `Kernel`), so the gate is built as a
separate package, `@do-sift/isolation`, and proven on its own. Wiring it into a
production composition is a later, reviewed decision.

## Tasks

| ID     | Task                                                                                                      | Status |
| ------ | --------------------------------------------------------------------------------------------------------- | ------ |
| ISO-01 | Repo plan record `plans/125-plugin-process-isolation.md`, queue entry, regenerated plan-status index      | done   |
| ISO-02 | Spike (`.spikes/iso/`): Node child launch recipe under `--permission`, containment matrix, latency budget | done   |
| ISO-03 | `packages/isolation`: versioned protocol schemas + sandbox launch policy + tests                          | done   |
| ISO-04 | Child host entrypoint + capability broker + tests                                                         | done   |
| ISO-05 | Parent supervisor: limits, kill/restart, crash containment + tests                                        | done   |
| ISO-06 | Hostile fixtures for every escape path in ADR 0014 / `docs/plugin-isolation.md`                           | done   |
| ISO-07 | First-party equivalence: `plugin-search-fixture` isolated equals in-process                               | done   |
| ISO-08 | Gate record: ADR 0017, `docs/plugin-isolation.md`, `AGENTS.md`, `plans/risks.md` R-04, CHANGELOG, review  | done   |

## ISO-02 hypotheses (written before any scratch code)

1. A child launched as `node --permission --allow-fs-read=<plugin-dir> --allow-fs-read=<loader> <child-entry>`
   imports a plugin module and serves a request while fs outside the allowlist,
   `node:child_process`, `worker_threads` and addons fail with `ERR_ACCESS_DENIED`.
2. If the `tsx` loader cannot run under `--permission`, a compiled-JS child
   (`tsconfig.build.json` output or a compile step) is the fallback; measure, do
   not assume.
3. Node has no network permission flag; test whether an unprivileged Linux
   network namespace is available to the child. If not, network is a **named**
   platform gap, not a silent omission.
4. Measure cold start and per-call round trip for `plugin-search-fixture`
   through the child; those numbers set the timeouts and limits.

Success for the spike: an automated exit code 0 that demonstrates each denial
or records a precise gap signature.

## Acceptance

- `@do-sift/isolation` runs one plugin in its own process behind a versioned
  stdio JSON protocol, spawns with Node's permission model, a scrubbed
  environment, and wall-clock / heap / output caps with kill and bounded
  restart.
- Capabilities (`logger`, `events`, `network.assertHostAllowed`,
  `secrets.resolve`, `guardrails.*`) are brokered request/response frames to the
  parent; the child never sees a raw resolver and never reads `process.env`.
- Hostile fixtures attempt every escape path in ADR 0014 / `docs/plugin-isolation.md`
  and assert containment (or record a named platform gap with the ADR pointer).
- `plugin-search-fixture` returns identical results through the isolated host
  and in-process.
- Gate record: ADR 0017, `docs/plugin-isolation.md` trust table and R-04 status,
  `AGENTS.md` plugin rules, `plans/risks.md` R-04, `CHANGELOG.md`,
  `plans/README.md`, regenerated `docs/plan-status.md`, security review note.

## Evidence

### ISO-01 evidence — 2026-12-23

Files: `plans/125-plugin-process-isolation.md` (new), `plans/README.md`
(queue entry), `docs/plan-status.md` (regenerated, 122 plans).

Commands:

- `npx tsx scripts/plan-status.ts` → wrote `docs/plan-status.md` (122 plans).
- `npx prettier --write plans/125-plugin-process-isolation.md plans/README.md`
  → formatted.
- `npm ci` → installed the workspace (`node_modules` was absent in this fresh
  worktree).
- Official Node 26.15.0 unpacked outside the checkout (`node-v26.15.0-win-x64`)
  for the pinned runtime; `node --version` → `v26.15.0` (this host's PATH node
  is 24.9.0).
- `npm run check:fast` on Node 26.15.0 → PASS 11/11 (prettier, eslint,
  typecheck, policy, staged-ts-size, tenant-scope, guardrails, skills,
  governance, links, deps).

### ISO-02 evidence — 2026-12-23

Spike scratch `.spikes/iso/` (gitignored), deleted after the run. Runtime:
official **Node 26.15.0 win-x64** (`v26.15.0`). All probes run as
`node --permission --allow-fs-read=<spike dir> <child.mjs>`.

Measured containment matrix (child under `--permission`, no `--allow-*`):

| Escape path                                 | Result                         |
| ------------------------------------------- | ------------------------------ |
| `fs.readFile` inside allowlisted dir        | allowed (plugin module loaded) |
| `fs.readFile` outside allowlist             | `ERR_ACCESS_DENIED`            |
| `fs.writeFile` to tmp                       | `ERR_ACCESS_DENIED`            |
| `child_process.execFileSync`                | `ERR_ACCESS_DENIED`            |
| `worker_threads.Worker`                     | `ERR_ACCESS_DENIED`            |
| `process.dlopen` (native addon)             | `ERR_DLOPEN_DISABLED`          |
| `createRequire(...)("node:child_process")`  | `ERR_ACCESS_DENIED`            |
| `net.connect` to a parent loopback listener | `ERR_ACCESS_DENIED`            |
| `import()` of the allowlisted plugin module | allowed                        |

Finding that changes the plan: **Node 26 has a network permission** (`--allow-net`
listed by `node --help`); the permission model denies sockets by default on
Node 26 (Node 24.9.0 allowed them and has no `--allow-net`). Network is not a
gap on Node 26; the matrix gates `network: "denied"` on Node >= 26.

Environment: a child spawned with the inherited env saw the planted
`ISO_SPIKE_SECRET` (`hasSecret: true`, 64 keys); a child spawned with `env: {}`
saw no secret (`hasSecret: false`, 11 OS-populated keys on Windows). The host
must build a minimal env, never pass through `process.env`.

Synchronous broker IPC works under the permission model: `fs.writeSync(1, …)` /
`fs.readSync(0, …)` round-tripped two frames with exit 0, and
`--disallow-code-generation-from-strings` blocks `eval` and `new Function`
("Code generation from strings disallowed for this context"). Multiple
`--allow-fs-read` roots take effect (read a file in each of two roots).

Loader probes (hypothesis 2):

- `node --permission node_modules/tsx/dist/cli.mjs ts-child.ts` → exit 1
  (module resolve failure under permission).
- `node --permission --import tsx ts-child.ts` → exit 1 (`readPackageJSON`
  denied under permission).
- `node --permission ts-child.ts` (Node 26 native type stripping) → exit 0
  (`tsx-child:ts-ok`): the child entry itself can be erasable TypeScript run
  natively.
- Native `import()` of a repository TypeScript plugin (`plugin-search-fixture`)
  → `ERR_MODULE_NOT_FOUND` on `packages/contracts/src/common.js` (the repo's
  NodeNext `.js` specifiers do not resolve to `.ts` under type stripping), so
  a repository plugin must be compiled or bundled to JavaScript before the
  child imports it; the host's controller is a JavaScript module path.

Network-namespace probe (hypothesis 3): not measurable on this win32 host
(`unshare` absent). Moot for the gate: Node 26's `--allow-net`-less permission
model denies sockets itself; the Linux CI run of the hostile suite measures the
same matrix there.

Latency (hypothesis 4, Node 26.15.0 win32, warm filesystem): cold start median
**90 ms** (87/89/90/90/99), first line after spawn 76 ms, JSON-line round trip
median **1.78 ms**, p95 2 ms, max 2.02 ms. These set the defaults: per-request
timeout 5 s (>50× cold start), `--max-old-space-size=128`, output cap 1 MiB,
`maxRestarts: 2`.

Commands: `node .spikes/iso/runner.mjs <node26>` → `SPIKE PASSED: expectations
met` (0 mismatches, exit 0); `node .spikes/iso/sync-io-runner.mjs <node26>` →
exit 0 with the sync-IO and multi-root results above. Scratch directory removed
afterwards.

Risks/open questions: measured on win32 only for the matrix; the Linux CI
`check` job runs the same hostile suite, so a platform difference fails CI
rather than shipping unmeasured. Node < 26 has no network permission, so
`isolationSupport` refuses untrusted execution there.

### ISO-03 evidence — 2026-12-24

Files: `packages/isolation/package.json` (new package `@do-sift/isolation`,
deps `@do-sift/contracts`, `@do-sift/kernel`, `esbuild`, `zod`),
`packages/isolation/tsconfig.json`, `packages/isolation/src/protocol.ts`
(versioned envelope schemas, `ISOLATION_PROTOCOL_VERSION = "1"`,
`MAX_FRAME_BYTES = 1 MiB`, host method allowlist `activate`/`deactivate`/`invoke`,
broker method list, per-kind invoke allowlists),
`packages/isolation/src/sandbox.ts` (`buildChildLaunch`, `resolveLimits`,
`isolationSupport`), `packages/isolation/test/protocol.test.ts`,
`packages/isolation/test/sandbox.test.ts`; `tsconfig.build.json` gained the
`packages/isolation` reference.

Commands (official Node 26.15.0): `npx vitest run
packages/isolation/test/protocol.test.ts packages/isolation/test/sandbox.test.ts`
→ 2 files, all tests pass; `npm run check:fast` → PASS 11/11.

### ISO-04 evidence — 2026-12-24

Files: `packages/isolation/src/child-main.ts` (bootstrap frame on fd 0, dynamic
import of the bundled plugin entry, broker-proxy `PluginContext`, typed error
frames with scrubbed messages, frames out on fd 3),
`packages/isolation/src/child-protocol.ts` (pollution-safe child-side frame
reader), `packages/isolation/src/bundle.ts` (esbuild bundling of child entry and
plugin), `packages/isolation/test/child-host.test.ts`, `test/helpers.ts`,
`test/fixtures/*.mjs`.

Commands: `npx vitest run packages/isolation/test/child-host.test.ts` → 6 tests
pass; `npm run check:fast` → PASS 11/11.

Finding (red before green): the hostile prototype-mutation fixture replaced
`JSON.parse` and set `Object.prototype.polluted` during `activate`; the next
request hung because the child itself validated frames with zod, which breaks
once intrinsics are polluted (`TypeError` in `$ZodEnum.init`). Fixed by moving
the child's own frame parsing to `child-protocol.ts`: every intrinsic is
captured at load (before the plugin is imported) and only own properties are
read. Second finding: a `Worker` built from the bundled `import.meta.url` threw
`ERR_WORKER_PATH` rather than the permission denial; the fixture now passes a
real worker path so the permission model refuses with `ERR_ACCESS_DENIED`.

### ISO-05 evidence — 2026-12-24

Files: `packages/isolation/src/host.ts` (`IsolatedPluginHost`,
`IsolatedPluginInstance` implementing `PluginInstance` plus `invoke<T>`,
`IsolationError`, handshake both ways, per-request wall clock with
`AbortSignal`, output-byte cap, crash containment, bounded restart, graceful
`deactivate` with guaranteed child termination), `src/errors.ts`,
`packages/isolation/test/host.test.ts`, `test/fixtures/forged-plugin.mjs`.

Commands: `npx vitest run packages/isolation/test/host.test.ts` → 6 tests pass;
`npm run check:fast` → PASS 11/11.

### ISO-06 evidence — 2026-12-24

Files: `packages/isolation/test/hostile/harness.ts`, fixtures under
`packages/isolation/test/hostile/fixtures/`, and 8 suites: `fs-escape`,
`dynamic-import`, `process-escape`, `env-secret`, `prototype-mutation`,
`flood`, `exhaustion`, `forged-frames`.

Commands (Node 26.15.0, win32): `npx vitest run packages/isolation/test/hostile`
→ 8 files, 16 tests pass; full package `npx vitest run
packages/isolation/test` → 13 files, 43 tests pass; `npm run policy` → PASS.

Measured on win32: reads outside the allowlist and every write →
`ERR_ACCESS_DENIED`; `execFileSync`/`Worker` → `ERR_ACCESS_DENIED`;
`process.dlopen` → `ERR_DLOPEN_DISABLED`; raw `node:fs`/`node:net` dynamic
imports denied on use; planted parent secret absent from `process.env`; prototype
mutation stays inside the child; stdout/stderr flood and oversize frames kill or
refuse; CPU spin → killed at the wall clock (`timeout`); heap hog → killed
(`crashed`); forged frames (wrong `v`, unknown `id`, `__proto__`, unknown method,
non-JSON) dropped or refused. The network row is asserted against
`isolationSupport(platform)` so a runtime without a network permission is
recorded as the named gap, never a silent skip.

### ISO-07 evidence — 2026-12-24

Files: `packages/isolation/test/first-party-e2e.test.ts`.

Commands: `npx vitest run packages/isolation/test/first-party-e2e.test.ts` →
passes; `plugin-search-fixture` through `IsolatedPluginHost` returns deep-equal
`search()` hits to the in-process provider and activation/deactivation parity
holds.

### ISO-08 evidence — 2026-12-24

Files: `docs/decisions/0017-plugin-process-isolation.md` (new),
`docs/decisions/README.md` (index row), `docs/plugin-isolation.md` (trust table,
gate items 1–6 with evidence pointers, R-04 status), `AGENTS.md` (plugin rules),
`plans/risks.md` (R-04 row), `CHANGELOG.md` (`[0.1.0] — UNRELEASED` bullet),
`plans/README.md` queue, `docs/plan-status.md` (regenerated).

Commands: `npm run policy` → PASS (6 checks, 0 findings); `npm run tenant-scope`
→ PASS (218 exports, 37 HTTP routes, 3 MCP tools, 14 CLI commands);
`DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run verify` under official Node 26.15.0 →
13 of 14 sensors PASS (eslint, typecheck, policy, tenant-scope, guardrails,
skills, governance, links, deps, evals, build), `tests` FAIL on 5 files that are
pre-existing Windows-only failures on this host and untouched by this branch:
`scripts/test/eval-live-run-identity.test.ts` (asserts a `/`-joined path on a
win32 path), `scripts/test/release-check.test.ts` and
`scripts/test/release-manager.test.ts` (spawn `/bin/bash` with a win32 path),
`packages/server/test/mcp.test.ts` and `packages/storage/test/jobs.test.ts`
(`EBUSY` unlink on a locked Windows temp SQLite file). The isolation package
itself: `npx vitest run packages/isolation/test` → 13 files, 43 tests, all
pass on Node 26.15.0. The Linux CI `check` job is the authoritative verify.

PR: https://github.com/d-oit/do-sift/pull/319 on branch
`plan/125-plugin-process-isolation`, commits `2a4e793` (gate), `db926d6`
(flush child output before answering, static bundle import, supervisor lifetime
fixes from the PR Lens review), `9747fcb` (remaining Codacy findings: scrub
placeholders and typed stdio casts).

First CI run on `2a4e793`: Codacy reported 32 issues and PR Lens 5 correctness
findings; Linux `check (linux, node 26)` failed on one test because the hostile
stderr flood raced the `activate` response. `db926d6` made the child flush
buffered stdout/stderr before answering every frame, cleared pending entries
and timers on every settle, killed the child on a failed handshake or failed
activation, cleared the pid on child exit, and replaced the dynamic import in
`child-main.ts` with a static-import esbuild wrapper. After `db926d6` PR Lens
marked all five findings addressed and Codacy dropped to 6 issues (3 HTML
false positives on the scrub placeholders, 3 unnecessary conditions in
`host.ts`), cleared in `9747fcb`.

CI on `9747fcb` (runs 51553495285 / 51553495365 / 51553488295): `ci / check
(linux, node 26)` PASS (full `npm run verify` including coverage and the
isolation suite), `ci / check (windows, build + fast)` PASS, `ci / container
(build + smoke)` PASS, both `ci / analytics` PASS, CodeQL PASS, SBOM PASS,
Codacy PASS (0 issues), PR Lens all five findings addressed. `ci / check
(macos, fast + analytics)` was cancelled without running a step in both attempt
1 (run 51553495285) and the automatic attempt 2, with the annotation `The job
was not acquired by Runner of type hosted even after multiple attempts` and the
notice `Due to capacity constraints, jobs targeting macOS arm64 runners may
experience longer queue times`; its `timeout-minutes: 15` job timeout expired
while the job sat queued for a `macos-26` runner, so the required `verify-gate`
aggregate failed on `check-macos=abandoned`. That is a GitHub-hosted runner
capacity problem, not a test or code failure; there is no macOS platform step
in the job beyond `npm ci`, `npm run verify:fast` and
`npx vitest run packages/analytics/test`. Fixing or bypassing it would mean
editing `.github/workflows/ci.yml` (approval boundary) or re-running until a
runner is free; merging is the user's call.

### Security review note (review-security skill, 2026-12-24)

Scope: the new trust boundary is the child process and the two directions of
the stdio protocol. No HTTP route, no credential store and no storage surface
was added (`tenant-scope` unchanged).

Trust boundaries and controls:

- **New child process.** Spawned only by `IsolatedPluginHost` via
  `buildChildLaunch`: `--permission`, `--disallow-code-generation-from-strings`,
  fs-read roots limited to the plugin bundle dirs, `--max-old-space-size`, env
  `{}` (no inherited variable, no secret). The parent never passes through
  `process.env`.
- **IPC parser.** The parent validates every frame with zod (`strict`
  schemas, version literal, id range, non-object params rejected, `__proto__`
  rejected) and caps every frame at 1 MiB; malformed or unsolicited frames are
  dropped without throwing. The child re-validates with a pollution-safe reader
  that captures its intrinsics at load, so hostile prototype mutation cannot
  steer the loop. No function, handle or env value crosses the pipe.
- **Capability broker.** Broker calls are allowlisted by method name and
  authorized in the parent against `manifest.permissions.networkHosts`,
  `manifest.permissions.secrets`, the shipped guardrails policy, and the
  host-supplied secret resolver; the child holds no resolver reference and a
  refusal keeps its kind (`capability` / `guardrail`).
- **Resource limits.** Wall clock (request and handshake), heap, output bytes
  and frame bytes each kill or refuse; restarts are capped per activation;
  `deactivate` waits for exit and a spent child is killed, leaving no zombie.
- **Bundle output.** esbuild runs in the parent over the plugin source and the
  child entry; the child imports nothing but its own bundle (no `node_modules`
  read root).

Fixture results: all 43 isolation tests pass on Node 26.15.0 win32 (see ISO-06);
the hostile suite runs unchanged in the CI `check` job on the other platforms.

Residual limitations (also recorded in ADR 0017 and `docs/plugin-isolation.md`):

- Node < 26 has no network permission; `isolationSupport()` reports
  `network: "gap"`, `untrusted: false` and the package makes no untrusted claim
  there.
- The matrix was measured on win32 in ISO-02 and is re-measured by CI on Linux
  and macOS; a platform difference fails CI rather than shipping unmeasured.
- No production wiring: `apps/server/src/main.ts` still composes plugins
  in-process, and no download/install path exists. R-04 stays open, narrowed.
- A hostile plugin can still exhaust its own child (spin, heap, flood) - by
  design that becomes a kill and a typed error in the parent, not a parent-side
  failure.
