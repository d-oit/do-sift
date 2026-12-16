# Plan 104 — TypeScript 7 + @types/node 26 spike (#250)

Status: SPIKE-01 and TYPES-01 done, TS7-01 blocked, TYPES-02 blocked on the floor decision (2026-12-15). Owner: maintainer.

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

| ID       | Task                                                                                                                         | Method / gate                   | Status  |
| -------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------- |
| SPIKE-01 | TS 7.0.2 + `@types/node` 26 compatibility spike, decided by exit codes.                                                      | `spike-and-resolve`; `tests`    | done    |
| TS7-01   | Upgrade `typescript` to 7.0.2. Attempted and blocked: no compiler API in the package, and `typescript-eslint` refuses TS 7.  | `vertical-event-slice`; `tests` | blocked |
| TYPES-01 | Move the OIDC JWK base type to `webcrypto.JsonWebKey` so the tree typechecks under `@types/node` 24 and 26.                  | `vertical-event-slice`; `tests` | done    |
| TYPES-02 | Bump `@types/node` to 26.x. Waits on the runtime-floor decision (24 vs 26): the types describe Node 26 APIs our floor lacks. | `vertical-event-slice`; `tests` | blocked |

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
- **`@types/node` 26 was not drop-in, and the reason is narrower than first
  recorded.** 26.6.12 declares the same optional-field `webcrypto.JsonWebKey`
  interface as 24; the break was the removed root export plus a changed
  _input_ type (`createPublicKey` takes `JsonWebKeyInput["key"]`, which is the
  root `JsonWebKey` with an index signature on 24 and `webcrypto.JsonWebKey` on
  26). TYPES-01 moved the base type and cast once at that call boundary, so the
  tree now typechecks on both versions. TYPES-02 still describes Node 26 APIs
  our Node 24 floor does not have; adopting it without raising the floor could
  admit APIs that fail at runtime on 24.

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

### TYPES-01 evidence (2026-12-15)

Files: `packages/auth/src/oidc.ts`, `plans/104-typescript7-node26-250.md`.

- `interface Jwk` now extends `webcrypto.JsonWebKey` (base shape reachable on
  both type majors); `kid` stays a local addition because a JWKS key id is not
  part of the interface. `createPublicKey({ key, format: "jwk" })` gained one
  explicit cast to `JsonWebKeyInput["key"]`, the version-correct input type,
  with a comment naming the two majors — the parsed entry is the same object
  either way.
- `tsc -p tsconfig.json --noEmit` with the installed `@types/node` 24 → exit 0.
- `tsc -p tsconfig.json --noEmit --typeRoots /tmp/ts26/node_modules/@types`
  (`@types/node` 26.6.12) → exit 0, i.e. the whole tree, not just `auth`, now
  accepts both majors. Before this change the same command failed with the
  five `JsonWebKey`/`kty`/`crv` errors recorded above.
- `npx vitest run packages/auth/test` → 38 passed (12 auth, 26 OIDC).

Risks/open questions: the single cast becomes unnecessary once 26 is adopted
(TS may then flag it as redundant, so TYPES-02 should remove it). TYPES-02
remains blocked on the runtime-floor decision; adopting 26 types while the
floor stays 24 would let code compile against APIs Node 24 lacks.

Status: done (spike, TYPES-01), TS7-01 blocked, TYPES-02 blocked on the floor decision.
