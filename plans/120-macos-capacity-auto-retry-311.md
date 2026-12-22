# Plan 120 — macOS capacity auto-retry for `check-macos` (issue #311)

Status: done

Owner: maintainer (workflow change, see "Approval boundaries" in `AGENTS.md`).
Method: `vertical-event-slice`.

## Context

`check (macos, fast + analytics)` (`check-macos` in `ci.yml`) is occasionally
cancelled by the hosted macOS fleet **before its first step runs**: the job
shows `conclusion: cancelled` with `steps: []`, every other job is green, and
`verify-gate` reports `failure` because a cancelled need is not `success`. The
run is red with nothing to fix; the only recovery today is a manual
`gh run rerun --failed`.

The measured evidence (issue #311, re-read through the Actions API on
2026-12-22):

| Run         | Event / branch                            | Jobs                                                                                                      | Verdict                       |
| ----------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------- |
| 49843973676 | `pull_request` `dependabot/…semver-7.8.6` | all `success`; `check (macos, fast + analytics)` `cancelled` with 0 steps; `verify-gate` `failure`        | capacity flake — retry        |
| 49814432807 | `pull_request` `types-02-node26-floor`    | `check (linux, node 26)` `cancelled` with 14 steps; macOS `cancelled` 0 steps; run conclusion `cancelled` | superseded — never retry      |
| 49897043317 | `pull_request`                            | `container (build + smoke)` `failure` with 8 steps; macOS `success`; `verify-gate` `failure`              | genuine failure — never retry |

GitHub's documented limits explain the shape rather than a repository setting:
hosted macOS runners are capped at 5 concurrent jobs on Free/Pro/Team and a
queued job is auto-cancelled only after 24 hours
(docs.github.com/en/actions/reference/limits), while the runner-acquisition
give-up window is far shorter (actions/runner#4833) — so an unstarted
cancellation is capacity, not code.

## Tasks

| ID     | Task                                                                                                                                                                                | Status |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| CAR-01 | `scripts/ci-auto-retry.ts`: pure `decideRetry` classifier over the run + jobs documents, plus a `gh`-driven CLI (single run and `--sweep`) that logs every decision with its reason | done   |
| CAR-02 | `scripts/test/ci-auto-retry.test.ts`: unit proof of both directions from fixtures shaped like the measured runs, plus a hermetic CLI replay against a stubbed `gh` on `PATH`        | done   |
| CAR-03 | `.github/workflows/ci-auto-retry.yml`: `workflow_run` on `ci` + a scheduled sweep, `actions: write` only, checkout/setup-node pinned by SHA, the decision left to the script        | done   |
| CAR-04 | `docs/ci-failure-triage.md` policy section, plan/CHANGELOG bookkeeping and `docs/plan-status.md` regeneration                                                                       | done   |

## Acceptance

- A run with the 49843973676 signature is requeued automatically within one
  trigger, and `verify-gate` re-evaluates without a human.
- A run with any genuinely failed job (49897043317) is never retried.
- A superseded run (49814432807: cancelled, steps executed) is never retried.
- The retry is bounded by `run_attempt` and every decision is logged with its
  reason; an unreadable API fails closed (exit 2, no rerun).
- A hermetic self-test (stubbed `gh`) proves both directions.

## CAR-01..CAR-04 evidence — 2026-12-22

Files: `scripts/ci-auto-retry.ts` (new), `scripts/test/ci-auto-retry.test.ts`
(new), `.github/workflows/ci-auto-retry.yml` (new), `docs/ci-failure-triage.md`,
`plans/120-macos-capacity-auto-retry-311.md`, `CHANGELOG.md`,
`docs/plan-status.md` (regenerated).

Commands:

- `npx vitest run scripts/test/ci-auto-retry.test.ts` → 20 passed. The CLI cases
  run the real script against a stubbed `gh` on `PATH` and assert the recorded
  calls, so "retried" and "not retried" are both proven from commands issued,
  not from the script's own wording.
- `node node_modules/typescript7/bin/tsc -p tsconfig.json --noEmit` → clean.
- `npm run check:fast` → green (prettier, eslint, typecheck, policy,
  tenant-scope, guardrails, skills, governance, links, deps).

Risks/open questions:

- The retry cannot be end-to-end proven locally: the first real exercise is a
  capacity flake in CI after merge. The classifier is pinned to the measured
  run shapes above, and a misclassification is visible in the retry run's own
  log (every decision and its reason is printed there), never silent.
- `merge_group` runs are out of scope: the merge queue drops and reruns a
  dequeued entry itself, so retrying one there would fight the queue.
- The scheduled sweep is a safety net for a dropped `workflow_run` event; the
  one-retry guard makes repeated ticks idempotent.

Status: done
