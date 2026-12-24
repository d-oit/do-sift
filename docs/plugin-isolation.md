# Plugin isolation: threat model and gate (#172)

This document is the readable companion to
[ADR 0014](decisions/0014-plugin-isolation-boundary.md). It records what the
current kernel does and does **not** protect, so no deployment claims a sandbox
it does not have.

## Trust levels

| Level                    | Example                                    | Current support                                          |
| ------------------------ | ------------------------------------------ | -------------------------------------------------------- |
| First-party built-in     | `packages/plugins/plugin-search-wikipedia` | In-process, trusted                                      |
| Operator-authored local  | A plugin committed by the operator         | In-process, trusted; `@do-sift/isolation` exists (below) |
| Signed/approved external | Distributed plugin with a signature        | **Design target only**                                   |
| Untrusted third-party    | Arbitrary downloaded code                  | **Not supported** (gate mechanism exists, no load path)  |

## Ambient authority an in-process plugin can reach

- `node:fs`, `node:net`, `node:child_process` via dynamic `import()` or a
  transitive dependency (static imports are linted, dynamic ones are not a
  boundary).
- `process.env`, including credentials the host exports.
- Native addons and shared memory.
- Prototype mutation (e.g. replacing `Array.prototype` methods used by the
  host).
- Unlimited CPU/memory unless the host process limits it.

The kernel's capability grants and import checks reduce **accidental** use and
make **intent** reviewable. They cannot stop hostile code.

## Gate before any untrusted execution

1. **Passed** — process boundary with a narrow versioned IPC protocol (v1
   stdio JSON frames, no host object handles): `packages/isolation/src/host.ts`,
   `packages/isolation/src/protocol.ts`; hostile fixture
   `forged-frames.test.ts` pins malformed/forged frames.
2. **Passed on Node ≥ 26** — filesystem, child processes, workers, addons,
   code generation and sockets are denied by Node's permission model, and the
   environment is scrubbed; capabilities are brokered to the parent. Evidence:
   `packages/isolation/test/hostile/` (fs, dynamic import, process, env). On
   Node < 26 sockets remain reachable: `isolationSupport()` reports that as a
   named gap and `untrusted: false`.
3. **Passed** — wall-clock, heap (`--max-old-space-size`), output and frame
   caps with kill and bounded restart: `exhaustion.test.ts`, `flood.test.ts`,
   `host.test.ts`.
4. **Passed** — hostile fixtures attempt every escape path in the table above:
   `packages/isolation/test/hostile/` (8 suites, 43 isolation tests total on
   Node 26.15.0 win32).
5. **Documented** — the measured platform matrix and the residual gaps are in
   [ADR 0017](decisions/0017-plugin-process-isolation.md); the same hostile
   suite re-measures on each CI platform.
6. **Recorded** — [ADR 0017](decisions/0017-plugin-process-isolation.md) and
   the security review note in `plans/125-plugin-process-isolation.md`.

Until a production composition actually wires an untrusted loading path, the
product still says **trusted plugins only**.

## R-04 status

Open, narrowed 2026-12-23. The R-04 gate mechanism exists and is proven on Node
≥ 26 (ADR 0017, plan 125): `@do-sift/isolation` runs one plugin per OS child
process behind a bounded protocol with hostile-fixture evidence. Mitigation
still in force: untrusted third-party execution stays disabled — there is no
download, discovery or install path, and `apps/server/src/main.ts` still
composes plugins in-process (trusted). Node < 26 keeps a named network gap
(`isolationSupport()` → `untrusted: false`). This is an honest residual risk:
the mechanism is not a claim that an untrusted plugin can be loaded yet.
