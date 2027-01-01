# Plan 136 — Operator backup command and pre-maintenance snapshot

Status: done (2027-01-01; BKP-03). Owner: agent.

## Context

`backupToFile` had no caller outside tests, and `docs/deployment.md` referred
to an `npm run backup` script that did not exist. The runbook told operators
to snapshot before `retention prune --confirm`, but the command did not do so
and no CLI command could take the snapshot.

## Scope and decisions

- Add the CLI command `backup create --out <new-file.db>` and the root
  `npm run backup` alias. Both call `backupToFile` and keep the no-replace
  guarantee and the remote URL refusal.
- A confirmed `retention prune` (not dry-run) takes a pre-maintenance snapshot
  before deleting rows. The path is `--backup <new-file.db>` when given, or
  `<db-file>.pre-retention-<UTC timestamp>.db` beside a local `file:` database
  URL. When there is no local database file and no `--backup`, the command
  exits with a usage error.
- If the snapshot fails, the command exits `1` and prunes nothing. Dry-run
  takes no snapshot and rejects `--backup`.
- The snapshot path prints as `backup_path` and is added to the JSON receipt
  as `backupPath` for confirmed runs.
- Cutoffs are validated before the snapshot so an invalid or current-day
  cutoff still fails before any snapshot or query.
- Update the runbook, CLI docs, changelog, and tenant-scope manifest
  (`cli:backup create` is a whole-database global operator command).

## Tasks

| ID     | Task                                                                                      | Method / gate                                               | Status |
| ------ | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------ |
| BKP-03 | Add operator backup command and pre-maintenance snapshot for confirmed retention pruning. | `vertical-event-slice`; `tests`, `feedback`, `verification` | done   |

## Acceptance

- Operators can take a backup with the CLI command or the npm alias.
- A confirmed `retention prune` snapshots the database before deleting rows
  and aborts with no deletion when the snapshot fails.
- Dry-run mode takes no snapshot.
- The docs no longer mention a missing script; tests cover both paths.
- Checks pass and evidence is recorded below.

## Evidence

### BKP-03 evidence — 2027-01-01

Files: `apps/cli/src/cli.ts`, `apps/cli/src/index.ts`,
`apps/cli/test/cli.test.ts`, `tests/security/cross-tenant-scope.test.ts`,
`scripts/tenant-scope-manifest.ts`, `package.json`, `docs/deployment.md`,
`CHANGELOG.md`, `plans/README.md`,
`plans/136-operator-backup-and-prune-snapshot.md`, `docs/plan-status.md`
(generated).

- Focused: `npx vitest run apps/cli/test/cli.test.ts
scripts/test/tenant-scope.test.ts` → PASS (2 files, 70 tests). The 4 new backup
  command tests cover a readable new snapshot, existing-path refusal,
  `--out` requirement, and remote URL refusal. The 5 new retention prune
  tests cover the pre-maintenance snapshot content, the timestamped default
  path beside a local database URL, aborting with no deletion when the
  snapshot fails, dry-run rejecting `--backup` with no snapshot, and
  `backupPath` in the exported receipt.
- Security: `npx vitest run -c vitest.unit.config.ts
tests/security/cross-tenant-scope.test.ts
tests/security/tenant-scope-required.test.ts` → PASS (2 files, 17 tests); the
  cross-tenant prune test now supplies a snapshot path and still deletes only
  the named tenant's job.
- CLI alias: `npm run backup -- --out <tmp>/snap.db --db
file:<tmp>/source.db` → exit 0, printed `backup_path` and `status success`,
  and wrote the snapshot file.
- `npm run check:fast` → PASS 11/11 (prettier, eslint, typecheck, policy,
  staged-ts-size, tenant-scope, guardrails, skills, governance, links, deps).
- `npm run plan:status` → wrote `docs/plan-status.md` (133 plans).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run verify` → PASS (exit 0): check 14/14
  (including tests, evals, build); workspace test pool passed (including 68
  tests in `apps/cli/test/cli.test.ts`); unit pool 16 files / 128 tests
  passed; coverage statements 83.55%, branches 77.83%, functions 84%, lines
  85.57%. The two real-Chromium tests were skipped locally because this VM
  lacks the browser libraries; CI runs them.

## Risks / open questions

- `retention prune-changes` (membership audit log) was out of scope and does
  not take a pre-maintenance snapshot.
