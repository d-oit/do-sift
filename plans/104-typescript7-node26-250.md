# Plan 104 — TypeScript 7 + @types/node 26 spike (#250)

Status: SPIKE-01 done, TS7-01 blocked (2026-12-15). Owner: maintainer.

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

| ID       | Task                                                                                                                        | Method / gate                   | Status   |
| -------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | -------- |
| SPIKE-01 | TS 7.0.2 + `@types/node` 26 compatibility spike, decided by exit codes.                                                     | `spike-and-resolve`; `tests`    | done     |
| TS7-01   | Upgrade `typescript` to 7.0.2. Attempted and blocked: no compiler API in the package, and `typescript-eslint` refuses TS 7. | `vertical-event-slice`; `tests` | blocked  |
| TYPES-01 | `@types/node` 26 slice: move the OIDC JWK type to `webcrypto.JsonWebKey`, decide the floor.                                 | `vertical-event-slice`; `tests` | proposed |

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

- **TS 7.0.2 is a drop-in for the compiler binary, not for the npm package.**
  The binary needs no source edits for the whole-tree typecheck or the full
  composite build. The first attempt to actually bump the dependency (below)
  proved the package ships no compiler API and that `typescript-eslint` refuses
  it, so TS7-01 is blocked rather than ready.
- **`@types/node` 26 is not drop-in.** It needs the OIDC JWK type change, and
  the new `webcrypto.JsonWebKey` is a union, so reading `.crv` may need
  narrowing — budget more than a one-line import. It also describes Node 26
  APIs, which our Node 24 floor does not have; adopting it without raising the
  floor could admit APIs that fail at runtime on 24.

### TS7-01 attempt — blocked (2026-12-15)

The bump was tried for real, not just with the compiler binary:

- `npm install --save-dev typescript@7.0.2` on Node 24.24.0 → lockfile churn of
  717 lines, almost all of it the new `@typescript/typescript-<platform>`
  optional packages.
- `eslint` → immediate failure: `Error: typescript-eslint does not support TS
7.0.` (`typescript-eslint` 8.75.0, `dist/index.js:52`). The lint sensor
  cannot run at all on TS 7.
- `tsc -p tsconfig.json --noEmit` → 15+ errors in `scripts/tenant-scope.ts`
  (`Property 'createProgram' does not exist on type 'typeof import(…/typescript/lib/version)'`,
  same for `readConfigFile`, `forEachChild`, `parseJsonConfigFileContent`,
  `sys`, `flattenDiagnosticMessageText`). `require("typescript")` in 7.0.2
  exports exactly two keys — `version` and `versionMajorMinor` — and the
  package `lib/` holds only `getExePath`, `tsc`, and `version`; the compiler
  API our scripts import is gone. `policy` and `tenant-scope` sensors fail as
  a consequence.
- Reverted with `git checkout -- package.json package-lock.json` plus
  `npm install --no-save typescript@6.0.3`; `tsc --version` reads 6.0.3 and the
  tree is clean.

**Why the first probe missed it:** the spike ran TS 7's compiler binary while
`node_modules/typescript` still resolved to 6.0.3, so API imports in
`scripts/**` typechecked against 6.0.3. A compiler-binary probe cannot answer
"is the package drop-in".

**Blockers to clear before TS7-01:** upstream `typescript-eslint` support for
TS 7, and an API strategy for `scripts/tenant-scope.ts` (and any other script
importing the compiler API) — either keep a 6.x package aliased for build-time
tooling or rewrite those scripts against a supported API surface.

Risks/open questions: the host Node (22.23.2) is below `engines >=24`, so the
upgrade slice must run its gates on Node 24 (CI already does). Whether the
project wants to raise the runtime floor to 26 is an owner decision, and
TYPES-01 should not merge before it is answered.

Status: done (spike), TS7-01 blocked, TYPES-01 proposed.
