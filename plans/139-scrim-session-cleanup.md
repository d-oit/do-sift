# Plan 139 — Scrim session directory cleanup

Status: done (2027-01-01). Owner: agent. Method:
`vertical-event-slice`; gates: `tests`, `policy`, `verification`.

## Context

Plan 138 (SCRIM-02) added the opt-in `ScrimDriver`. In profile mode it
uses `scrim --session <profileDir>` for each action. Scrim stores session
state in that directory (`state.json`, `blobs/`). The driver does not remove
the directory after use today. Leftover directories can grow on disk and may
keep session data longer than intended.

This plan cleans up scrim session directories after the driver closes,
while preserving explicit user-supplied profile directories when requested.

## Scope and decisions

- Add an option to `ScrimDriverOptions` to control cleanup behavior, for
  example `cleanupSessionDir?: boolean`. Default to `true` for driver-created
  temporary session directories.
- When a caller supplies `profileDir`, do not delete it by default. The
  caller owns that directory and may reuse it across runs.
- When the driver creates a temporary session directory internally, delete it
  during `close()` after the scrim process exits.
- Delete the directory only after confirming the scrim process has stopped.
  Do not delete while the process is still running.
- Use the existing file system utilities already used by the repo. Do not add
  a new dependency.
- Keep the driver policy-free. Cleanup is resource handling, not site policy.
- Update `docs/guardrails.md` and code comments to state cleanup behavior and
  the user-owned profile directory rule.

## Tasks

| ID       | Task                                                                          | Method / gate                                             | Status  |
| -------- | ----------------------------------------------------------------------------- | --------------------------------------------------------- | ------- |
| SCRIM-03 | Add optional session directory cleanup to ScrimDriver and cover it with tests | `vertical-event-slice`; `tests`, `policy`, `verification` | planned |

## Acceptance

- `ScrimDriver` accepts a cleanup option and deletes only driver-created
  temporary session directories by default.
- Caller-supplied `profileDir` directories are preserved unless the caller
  explicitly opts in to cleanup.
- Cleanup runs only after `close()` confirms the scrim process has exited.
- Tests cover: temporary directory deleted, supplied directory preserved,
  cleanup disabled, and cleanup failure reported without hiding the original
  close result.
- `npm run check:fast` and `npx vitest run packages/browser-driver` pass.
- Docs state which directories are deleted and which are preserved.

## Risks and open questions

- Cross-platform deletion behavior may differ between Linux, Windows, and macOS.
- A crash before `close()` could leave a temporary directory behind. A future
  enhancement could add stale-directory cleanup on startup.
- Tests must avoid deleting real user directories. Use temporary directories
  created inside the test workspace.
