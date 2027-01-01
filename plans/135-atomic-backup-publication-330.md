# Plan 135 — Atomic no-replace local backup publication (issue #330)

Status: done (2027-01-01; BKP-01, issue #330). Owner: agent.

## Context

`backupToFile` documented that the destination must not exist and relied on
`VACUUM INTO` to refuse existing files. That assumption was false: SQLite
`VACUUM INTO` accepts an existing zero-byte file, and interrupted outputs can
be incomplete. The old overwrite test used a populated snapshot only.

Reproduced with the pinned `@libsql/client` 0.18.0 on Linux: against an
in-memory database with an `owners` table, `VACUUM INTO` on an existing
zero-byte file replaced it with a readable 12288-byte database (`SQLite format
3` header). A populated non-database destination failed with `SQLITE_NOTADB`
from SQLite rather than a backup refusal.

## Scope and decisions

- Stage the snapshot in a private directory created by `mkdtemp` inside the
  destination directory (mode 0700, same filesystem as the destination), then
  run `VACUUM INTO` on the staging file only.
- Publish the completed staging file with an atomic no-replace hard link
  (`link(staging, destination)`). `link` creates the new name only when it
  does not exist and fails with `EEXIST` otherwise; there is no existence
  check followed by a replacing rename.
- Preserve every existing destination byte-for-byte (populated or zero-byte):
  the destination is never opened or modified before the link. A non-`EEXIST`
  link failure means the filesystem cannot provide the no-replace guarantee
  and becomes an explicit `BackupError` naming the hard-link requirement. No
  final file appears in that case.
- Clean up the owned staging directory on handled failures (snapshot creation
  or publication) and best-effort after successful publication. A staging
  directory creation failure becomes an explicit `BackupError`.
- Two racing writers each stage privately; the hard link decides the winner,
  so exactly one succeeds and the loser gets `BackupError` (`already exists`)
  with its staging cleaned.
- Remote URL refusal, `openRestore`, `verifyRestore`, and the full restore
  rehearsal are unchanged.
- Document local filesystem requirements in `docs/deployment.md`. Enable
  `security/detect-non-literal-fs-filename` locally for
  `packages/storage/src/backup.ts` with a narrow line-scoped suppression on
  the `link` call (ADR 0014).

## Tasks

| ID     | Task                                                                                      | Method / gate                                               | Status |
| ------ | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------ |
| BKP-01 | Publish local backups by staged atomic no-replace link; preserve existing paths and races | `vertical-event-slice`; `tests`, `feedback`, `verification` | done   |
| BKP-02 | Run the backup publication suite on the Windows and macOS CI jobs (#330)                  | `tests`, `feedback`, `verification`                         | done   |

## Acceptance

- Stage in a private location on the destination filesystem. Publish the
  completed snapshot with a no-replace operation. Avoid an existence check
  followed by a replacing rename. Fail explicitly if the filesystem cannot
  provide the guarantee.
- Preserve populated and empty existing destinations byte-for-byte. Two
  writers racing for the same path must yield exactly one success and one
  readable snapshot.
- Inject failure after staging and before publication. No incomplete final
  file should appear. Clean up owned staging files on handled errors.
- Keep remote URL refusal and the full restore rehearsal passing. Verify on
  supported operating systems and document the local filesystem requirements.
- Run `packages/storage/test/backup.test.ts` on the Windows and macOS CI jobs
  so the NTFS and APFS hard-link publication paths are exercised (#330).

## Evidence

### BKP-01 evidence — 2027-01-01

Files: `packages/storage/src/backup.ts`,
`packages/storage/test/backup.test.ts`, `docs/deployment.md`,
`eslint.config.mjs`, `CHANGELOG.md`, `plans/README.md`,
`plans/135-atomic-backup-publication-330.md`, `docs/plan-status.md`
(generated).

- Spike with pinned `@libsql/client` 0.18.0: `VACUUM INTO` on an existing
  zero-byte destination produced a 12288-byte readable SQLite database
  (`SQLite format 3` header), confirming the issue; `link` to an existing path
  failed with `EEXIST` and preserved the existing bytes.
- Red: `npx vitest run packages/storage/test/backup.test.ts` → FAIL (4 failed
  | 5 passed: populated valid-bytes rejection threw `LibsqlError` instead of
  `BackupError`, race loser threw `LibsqlError` instead of `BackupError`, and
  the two injected publication-failure tests resolved because the old code
  performed no link step). The same file later confirmed the zero-byte
  overwrite in the spike.
- Green: `npx vitest run packages/storage/test/backup.test.ts` → PASS (9
  tests). Covers snapshot verification, post-backup isolation, populated and
  zero-byte destinations preserved byte-for-byte, two-writer race with one
  winner and one readable snapshot, injected failure after complete staging
  and before publication (no final file, staging cleaned, staged header
  `SQLite format 3`), explicit refusal for a filesystem that cannot hard-link,
  staging cleanup when snapshot creation fails, remote URL refusal with Turso
  guidance, and the full total-loss restore rehearsal with FTS.
- `npx prettier --check packages/storage/src/backup.ts packages/storage/test/backup.test.ts docs/deployment.md CHANGELOG.md eslint.config.mjs`
  → PASS; `npx eslint packages/storage/src/backup.ts packages/storage/test/backup.test.ts eslint.config.mjs`
  → PASS (0 errors, 0 warnings).
- `npm run plan:status` → wrote `docs/plan-status.md` (132 plans).
- `npm run check:fast` → PASS 11/11 (prettier, eslint, typecheck, policy,
  staged-ts-size, tenant-scope, guardrails, skills, governance, links, deps).
- `npm run build` → PASS (`tsc -b tsconfig.build.json`).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run verify` → PASS (exit 0): check 14/14
  (prettier, eslint, typecheck, policy, staged-ts-size, tenant-scope,
  guardrails, skills, governance, links, deps, tests, evals, build); workspace
  test pool 143 files / 1424 tests passed (including 9/9 in
  `packages/storage/test/backup.test.ts`); unit pool 16 files / 128 tests
  passed; coverage statements 83.54%, branches 77.79%, functions 83.88%,
  lines 85.52% (floor 85%). The two real-Chromium tests were skipped locally
  because this VM lacks the browser system libraries; CI runs them.

### BKP-02 evidence — 2027-01-01

Files: `.github/workflows/ci.yml`, `scripts/ci-contract.ts`,
`scripts/test/ci-contract.test.ts`, `docs/github-hardening.md`,
`CHANGELOG.md`, `plans/README.md`,
`plans/135-atomic-backup-publication-330.md`.

- `check-windows` now runs `npx vitest run packages/storage/test/backup.test.ts`
  after `npm run build` and `npm run verify:fast`; `check-macos` runs the same
  command after `npm run verify:fast` and before the analytics suite.
- `scripts/ci-contract.ts` parity requirements require the backup command in
  both jobs, and `scripts/test/ci-contract.test.ts` adds a failure test when
  either job drops it. `npx vitest run scripts/test/ci-contract.test.ts` → PASS
  (1 file, 18 tests); `npx tsx scripts/ci-contract.ts` → PASS
  (`ci-contract: PASS — verify-gate gate + canonical commands`).
- `docs/github-hardening.md` records the updated job contents.

Risks/open questions:

- This environment is Linux only, so the Windows (NTFS) and macOS (APFS) jobs
  could not be executed here. The workflow change schedules the backup suite
  on both; the actual cross-OS results will come from the CI run for the pull
  request. No CI run was triggered from this workspace. A filesystem without
  hard-link support fails explicitly with a clear `BackupError` rather than
  silently replacing.
- A successful hard link followed by a failed staging cleanup leaves a private
  `.do-sift-backup-*` directory behind; cleanup is best-effort and never turns
  a published backup into a failure.
