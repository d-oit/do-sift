# Plan 119 — TypeScript 7.1 API adoption and the dependency bump (plan 104 TS7-01 follow-up)

Status: proposed

Owner: maintainer (the dependency bump is owner-gated until the upstream
peer range admits TS 7). Method: `vertical-event-slice` for the API migration;
`spike-and-resolve` for TS-API-01 while 7.1 packaging is still settling.

## Context

Plan 104 shipped the TS 7 **compiler binary** through a `typescript7` alias
(`npm:typescript@~7.0.2`) while `typescript` stays `~6.0.3`, because TS 7.0
ships no compiler API and `typescript-eslint` refuses TS 7. Re-reading the
registry on 2026-12-19:

- `typescript` latest is now **7.1.2** and exports a documented API surface
  (`./sync`, `./async`, `./ast`, `./fs`, …) instead of only `version`. The
  blocker plan 104 recorded ("no stable programmatic API before 7.1") is
  therefore resolved upstream.
- `typescript-eslint` 8.76.0 (and canary 8.76.1-alpha.21) still peers
  `typescript >=4.8.4 <6.1.0`. The lint sensor would fail immediately
  (`typescript-eslint does not support TS 7.0.`), so the single `typescript`
  dependency cannot move yet without weakening lint, which this repo never
  does.
- `scripts/tenant-scope.ts` and `scripts/policy.ts` import the TS 6 compiler
  API (`createProgram`, `readConfigFile`, `parseJsonConfigFileContent`,
  `forEachChild`, `sys`, …). TS 7.1 renamed most of it (`ts.sync.*`, `ts.ast.*`),
  so those imports must migrate before the package can be swapped.

Two separable outcomes: (a) move the API scripts onto the TS 7.1 surface while
keeping a TS 6 package for lint, and (b) delete the alias once
`typescript-eslint` admits TS 7.

## Tasks

| ID       | Task                                                                                                                                                                         | Status             |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| TSAPI-01 | Spike (`.spikes/ts71/`): map each compiler-API call in `scripts/**` to its TS 7.1 equivalent and typecheck against `typescript@7.1.2`; record which calls have no equivalent | done (#306)        |
| TSAPI-02 | Migrate `scripts/tenant-scope.ts` and `scripts/policy.ts` (and any other importer) to the 7.1 API, verified by their own tests plus the `policy`/`tenant-scope` sensors      | done (#306)        |
| TSAPI-03 | Prove equivalence on a fixture tree: old vs new API scripts produce identical findings on the repo and on planted violations                                                 | done (#306)        |
| TS7-02   | When `typescript-eslint` peers admit TS 7: drop the `typescript7` alias, set one `typescript` to 7.1.x, refresh the lockfile, and keep every sensor green                    | blocked (upstream) |
| TS7-03   | Update `AGENTS.md` (the TS 7 note), `plans/README.md` and the CHANGELOG for the final state                                                                                  | proposed           |

## Acceptance

- TSAPI-02/03: the API scripts run on the 7.1 surface with identical findings
  (exit codes and a diff of results), and the `policy` and `tenant-scope`
  sensors stay green with no suppression added.
- TS7-02: `npm run signals -- verify --set verification` green on a single
  `typescript` 7.1.x, with the `lint` sensor genuinely running (no
  `--no-verify`, no rule removal, no peer override that hides the failure).
- No step edits `scripts/policy.ts`'s policy list or `plans/invariants.json`
  to make a check pass.

## TSAPI-01 evidence (2026-12-19) — API mapping spike, done

Spike in `.spikes/ts71/` with `typescript@7.1.2` (removed afterwards). Findings:

- The 7.1 API is a client to the compiler process: `new API()` (`typescript7/sync`)
  lazily starts it. Programs and checkers exist only inside a snapshot
  (`api.createSnapshot({ createPrograms: [{ rootFiles, compilerOptions }] })`
  → `snapshot.getProjects()[0]` → `project.program`, `project.checker`).
- The AST and node predicates live in `typescript7/ast` (`isClassDeclaration`,
  `getLeadingCommentRanges`, `canHaveModifiers`, …) and operate on snapshot
  nodes. `SyntaxKind`, `SymbolFlags`, `ScriptTarget` come from the subpaths
  shown; `forEachChild` is gone (use `node.forEachChild`).
- Checker results are **handles**, not nodes: `symbol.declarations` entries have
  only `kind`/`index`/`path` and must be `resolve()`d (optionally with a
  `Project`) before `is…` predicates or member access.
- `program.getTypeChecker()` is gone; the checker is `project.checker`.
  `program.getSourceFiles()` is gone; use `getSourceFileNames()` +
  `getSourceFile(name)`. `getSyntacticDiagnostics(file)` and
  `flattenDiagnosticMessage(diagnostic, " ")` take/return the 7.1 shapes.
- Modifiers are read from `node.modifiers` (the `getModifiers` helper is gone);
  `ts.isTypeAssertion` replaces `isTypeAssertionExpression`.

| Call                                               | 7.1 equivalent                                          |
| -------------------------------------------------- | ------------------------------------------------------- |
| `ts.createSourceFile`                              | `api.createSourceFile` (a lease; `dispose()` it)        |
| `ts.createProgram`                                 | `api.createSnapshot` → `project.program`                |
| `program.getTypeChecker()`                         | `project.checker`                                       |
| `program.getSourceFiles()`                         | `program.getSourceFileNames()` + `getSourceFile`        |
| `ts.readConfigFile` / `parseJsonConfigFileContent` | `api.readConfigFile` / `api.parseJsonConfigFileContent` |
| `ts.sys`                                           | not needed: the API host owns the filesystem            |
| `program.getSyntacticDiagnostics(sourceFile)`      | `program.getSyntacticDiagnostics(fileName)`             |
| `ts.flattenDiagnosticMessageText`                  | `flattenDiagnosticMessage(diagnostic, " ")`             |
| `ts.forEachChild`                                  | `node.forEachChild`                                     |
| `ts.getModifiers`                                  | `node.modifiers`                                        |
| `ts.SymbolFlags`                                   | `SymbolFlags` from `typescript7/sync`                   |
| `symbol.declarations[i]` (node)                    | `symbol.declarations[i].resolve(project?)`              |

### TSAPI-02 / TSAPI-03 evidence (2026-12-19) — migrated with identical results

Files: `scripts/policy.ts`, `scripts/tenant-scope.ts`, `package.json` (the
`typescript7` alias moves from `~7.0.2` to `~7.1.2`), `package-lock.json`.
`typescript` stays at `~6.0.3` for `typescript-eslint`; both packages coexist
(`node_modules/typescript` 6.0.3, `node_modules/typescript7` 7.1.2).

- `policy.ts`: one API per stealth scan; comment stripping uses
  `api.createSourceFile` + `ast.get*CommentRanges` + `node.forEachChild`.
- `tenant-scope.ts`: `withCompilerSession` opens one snapshot and always
  disposes it (the inventory surfaces config/session failures as issues, as
  before); `collectExportPaths` resolves declaration handles and reads the
  checker from the project; every `forEachChild` is node-level.
- Equivalence (same commands before and after, recorded in
  `.spikes/ts71/baseline/`):
  - `npm run policy` → `policy: PASS (6 checks, 0 findings)` (identical).
  - `npm run tenant-scope` → `tenant-scope: PASS (218 exports, 37 HTTP routes, 3 MCP tools, 14 CLI commands)` (identical).
  - Planted violations (a stealth reference in `packages/storage`, a new
    unclassified tenant export): identical findings before and after
    (`[noStealthPatterns] packages/storage/src/index.ts:108`, `unclassified exports entry storage.spikeTenantExport`).
  - `npx vitest run scripts/test/tenant-scope.test.ts` → 2 passed.
  - `npm run typecheck` (the repo's TS 7.1 binary) → clean.

## Blockers and decisions

- **TS7-02 is upstream-blocked**, verified 2026-12-19 and re-checked the same
  day after #306 merged: `typescript-eslint` latest 8.76.0 →
  `typescript >=4.8.4 <6.1.0`; canary 8.76.1-alpha.21 the same; installed
  8.75.0 the same; issue `typescript-eslint/typescript-eslint#10940` still
  open. The canary's peer range is the earliest unblock signal. Re-check
  before starting; never install with `--force`/`--legacy-peer-deps` to get
  past it.
- **Decision needed (owner):** whether to keep the alias until lint supports
  TS 7 (recommended: yes, it is already the working state) or to adopt a
  peer-range override once TSAPI work lands. An override hides a real
  incompatibility, so it needs explicit approval and a recorded re-check date.
- **Decision needed (owner):** if `ts.sync.*` cannot express a call the
  scripts rely on, rewrite that script against `ts.ast.*` or keep the TS 6
  package for it (documented, pinned, and covered by its own tests).

## Notes

- The Go toolchain is not committed here: any spike downloads into
  `.spikes/` and is removed afterwards (it is gitignored, but the `policy`
  sensor scans the working tree, so stray certificate fixtures from module
  caches fail `noSecretLikeFiles`).
