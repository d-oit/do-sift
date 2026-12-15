# Plan 104 — TypeScript 7 + @types/node 26 spike (#250)

Status: SPIKE-01 done (2026-12-15, deferred upgrade slices). Owner: maintainer.

## Context

Issue #250 asks to plan `typescript` 6.0.3 → 7.0.2 (the Go-native compiler) and
`@types/node` 24.19.2 → 26.6.x, two majors ahead of the project's Node 24
floor. The issue asks for a spike before any upgrade, so this plan records the
spike only: no dependency, lockfile, or source file was changed.

## Hypothesis and the single uncertainty

- **H1.** TypeScript 7.0.2 accepts this tree unchanged under `strict`,
  `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`,
  `verbatimModuleSyntax`, `NodeNext`, and composite project references.
- **H2.** `@types/node` 26 is a drop-in for the Node APIs the tree uses.

The uncertain thing: does either major force source edits, or is a version bump
enough?

## Method

Scratch lived in the gitignored `.spikes/ts7` directory and was deleted after
the run. `typescript@7.0.2` and `@types/node@26.6.12` were installed there; the
probes ran against the real tree, so no manifest, lockfile, or source file was
touched. The host ships Node 22.23.2 while `engines` requires `>=24`, so the
spike ran on the official `node-v24.24.0-linux-x64` tarball unpacked in `/tmp`
(Node v24.24.0, npm 11.21.3).

## Tasks

| ID       | Task                                                                                        | Method / gate                   | Status   |
| -------- | ------------------------------------------------------------------------------------------- | ------------------------------- | -------- |
| SPIKE-01 | TS 7.0.2 + `@types/node` 26 compatibility spike, decided by exit codes.                     | `spike-and-resolve`; `tests`    | done     |
| TS7-01   | Upgrade slice in its own PR: `typescript` 7.0.2 with the current `@types/node` 24.x.        | `vertical-event-slice`; `tests` | proposed |
| TYPES-01 | `@types/node` 26 slice: move the OIDC JWK type to `webcrypto.JsonWebKey`, decide the floor. | `vertical-event-slice`; `tests` | proposed |

## Evidence

### SPIKE-01 evidence (2026-12-15)

- `node -v` inside the tarball → `v24.24.0`; `npm -v` → `11.21.3`.
- `.spikes/ts7/node_modules/.bin/tsc --version` → `Version 7.0.2`; the `bin`
  is a Node launcher over the native binary, and `--help` lists `--build, -b`.
- **Negative control** (`/tmp/ts7-probe`, mirrored compiler flags): a
  deliberate `{ a: "x", b: undefined }` against an `exactOptionalPropertyTypes`
  optional produced `error TS2375` and exit 1 — the compiler really reports, so
  a clean run is not a silent no-op.
- **Repo typecheck, TS 7 + current `@types/node` 24**:
  `tsc -p tsconfig.json --noEmit` → exit 0, 368 repo files read, 0.66 s wall
  (the TS 6 `typecheck` sensor takes ~2-5 s on this host).
- **Repo build, TS 7**: `tsc -b tsconfig.build.json --force` → exit 0 across the
  8 composite projects, `packages/server/dist/research-diff.js` and
  `packages/storage/dist/collections.js` rewritten, ~0.3 s wall.
- **`@types/node` 26**: `tsc -p tsconfig.json --noEmit --typeRoots
.spikes/ts7/node_modules/@types` → exit 1 with five errors in
  `packages/auth/src/oidc.ts`: `node:crypto` no longer exports `JsonWebKey`
  (import at line 12), and `interface Jwk extends JsonWebKey` (line 38) loses
  `kty`/`crv`/`use`/`alg`/`kid`, so the reads at lines 175, 178, 204 (twice)
  fail. In 26.6.12 the type is reachable only as `webcrypto.JsonWebKey`
  (`crypto.d.ts` uses it for `JsonWebKeyInput.key` and `webcrypto` options).
- `tsx` and `vitest` transform without typechecking, so the TS major changes
  the `typecheck` and `build` sensors only; it does not change test execution.

## Verdict

- **TS 7.0.2 is a drop-in here.** No source edits were needed for either the
  whole-tree typecheck or the full composite build. The upgrade is a version
  bump in its own PR, gated on `check:fast`/`verify` running on Node 24.
- **`@types/node` 26 is not drop-in.** It needs the OIDC JWK type change, and
  the new `webcrypto.JsonWebKey` is a union, so reading `.crv` may need
  narrowing — budget more than a one-line import. It also describes Node 26
  APIs, which our Node 24 floor does not have; adopting it without raising the
  floor could admit APIs that fail at runtime on 24.

Risks/open questions: the host Node (22.23.2) is below `engines >=24`, so the
upgrade slice must run its gates on Node 24 (CI already does). Whether the
project wants to raise the runtime floor to 26 is an owner decision, and
TYPES-01 should not merge before it is answered.

Status: done.
