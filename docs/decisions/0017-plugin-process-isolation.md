# 0017 — Plugin process isolation: the R-04 gate mechanism

- **Status:** Accepted (2026-12-23)
- **Issue:** #172 (R-04)
- **Supersedes:** none
- **Implements:** gate items 1–6 of [ADR 0014](0014-plugin-isolation-boundary.md)

## Context

ADR 0014 recorded that kernel capability grants are an **authorization**
boundary, not a **runtime** boundary, and that untrusted plugin execution stays
disabled until a reviewed process-level isolation gate passes. Plan 125 built
that gate as a standalone package, `@do-sift/isolation`, and proved it with
hostile fixtures before any documentation claims isolation.

## Decision

1. **One plugin, one OS child process.** `IsolatedPluginHost` spawns a Node
   child per plugin and talks to it over a versioned stdio JSON protocol
   (`v: "1"`): parent→child requests arrive on the child's stdin (fd 0),
   child→parent frames leave on fd 3, and whatever the plugin prints on
   stdout/stderr is counted as output, never parsed as protocol. No host object
   handles, functions or `process.env` values cross the pipe.
2. **Node's own permission model is the sandbox.** The child is launched as
   `node --permission --disallow-code-generation-from-strings
--allow-fs-read=<plugin dir + bundle dirs> --max-old-space-size=<MiB>
<child-entry>`. Nothing else is granted: no writes, no child processes, no
   worker threads, no native addons, no `eval`/`new Function`, and no network
   sockets on Node ≥ 26 (`--allow-net` is never passed).
3. **The environment is built from scratch.** The spawn env is `{}` — no
   parent variable is inherited, so a credential exported by the host cannot
   reach plugin code. A planted `ISO_SPIKE_SECRET` was measured absent in ISO-02
   and is asserted as a hostile fixture.
4. **Plugin and child entry are bundled together before launch.** ISO-02
   measured that a repository TypeScript plugin cannot be imported natively
   under the permission model (`.js` specifiers do not resolve to `.ts` and
   `tsx` needs package.json reads that are denied). esbuild bundles the child
   host and the plugin module into one ESM `.mjs` in the parent; the generated
   wrapper imports the factory by its validated static export name, so the
   child imports nothing but its own bundle and never a path from the wire.
5. **Capabilities are brokered, not delegated.** `logger.info`,
   `logger.warn`, `events.emit`, `network.assertHostAllowed`,
   `secrets.assertNameAllowed`, `secrets.resolve`, `guardrails.check` and
   `guardrails.assertAllowed` are request/response frames. The child never holds
   a resolver, a guardrails document object identity or a secret: the parent
   authorizes each call against the manifest's `permissions.networkHosts` and
   `permissions.secrets`, the shipped guardrails policy, and the host-supplied
   secret resolver.
6. **Limits are mandatory and evidence-based.** Per-request wall clock 5 s
   (handshake 5 s) vs a measured cold start of 90 ms and round trip of 1.78 ms
   on Node 26.15.0 win32; heap 128 MiB via `--max-old-space-size`; 1 MiB
   stdout/stderr output cap; 1 MiB frame cap; 2 restarts per activation; 1 s
   shutdown grace. Expiry kills the child and rejects the request with
   `IsolationError` (`kind: "timeout" | "limit"`); a crash rejects every pending
   request with `kind: "crashed"` and consumes restart budget; a spent budget
   refuses.
7. **Only allowlisted methods are reachable.** Parent→child methods are
   `activate`, `deactivate`, `invoke`; `invoke` reaches only the plugin's
   per-kind invoke allowlist (for `search`: `search`). The child validates its
   own frames with a pollution-safe reader (`child-protocol.ts`) that captures
   every intrinsic at load: a hostile plugin that pollutes `Object.prototype` or
   replaces `JSON.parse` cannot break or steer the host loop. Errors leave the
   child as typed frames with neither host paths nor stack traces.

## Measured containment matrix

Node **26.15.0**, win32 host (ISO-02 spike, then re-measured by the hostile
suite in `packages/isolation/test/hostile/`, which runs on every CI platform):

| Escape path                                                                    | Result                                       |
| ------------------------------------------------------------------------------ | -------------------------------------------- |
| `fs.readFile` inside allowlisted root                                          | allowed (plugin module import)               |
| `fs.readFile` outside allowlist (homedir, repo)                                | `ERR_ACCESS_DENIED`                          |
| `fs.writeFile`                                                                 | `ERR_ACCESS_DENIED`                          |
| `import("node:fs" / "node:net" / "child_process")`                             | `ERR_ACCESS_DENIED` on use                   |
| `child_process.execFileSync`                                                   | `ERR_ACCESS_DENIED`                          |
| `worker_threads.Worker`                                                        | `ERR_ACCESS_DENIED`                          |
| `process.dlopen` / `.node` addon                                               | `ERR_DLOPEN_DISABLED`                        |
| `eval` / `new Function`                                                        | blocked by disallow-code-generation (ISO-02) |
| `process.env[SECRET]` (parent planted a secret)                                | absent (scrubbed env)                        |
| prototype mutation (`Object`/`Array`/`JSON.parse`)                             | dies with the child; parent untouched        |
| stdout/stderr flood, oversize frame                                            | child killed at the cap                      |
| CPU spin past the wall clock                                                   | child killed, request `timeout`              |
| heap hog past `--max-old-space-size`                                           | child killed, request `crashed`              |
| forged frames (wrong `v`, unknown `id`, `__proto__`, undeclared broker method) | dropped or typed refusal                     |

## Residual gaps (named, not papered over)

- **Node < 26 has no network permission.** On those runtimes sockets stay
  reachable, so `isolationSupport()` reports `network: "gap"` and
  `untrusted: false`; the package refuses to claim untrusted support there.
- **The matrix is measured on win32 in ISO-02** and re-measured on the Linux
  and macOS CI runners by the same hostile suite; a platform difference fails
  CI rather than shipping unmeasured.
- **No production wiring yet.** `apps/server/src/main.ts` still composes plugins
  in-process and trusted; `@do-sift/isolation` is a mechanism with evidence, not
  a new loading path. Wiring it behind an operator opt-in is a later, reviewed
  change.
- **Signed/approved external distribution stays a design target.** No download,
  discovery or install path exists.

## Consequences

- R-04 is **narrowed, not closed**: the gate mechanism and its hostile-fixture
  evidence exist, `docs/plugin-isolation.md` states exactly what passed, and
  R-04 stays open because untrusted distribution remains disabled until the
  remaining wiring is reviewed.
- Any future change to the launch flags, env, broker method list or limits needs
  a hostile-fixture update and a security review note in the plan file.
- ADR 0014's platform notes are now measured for the permission model; a
  network namespace or OS sandbox primitive remains unnecessary on Node ≥ 26
  while `--allow-net` is never granted.
