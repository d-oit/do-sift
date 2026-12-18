# Plan 099 — Check timing and verification reliability

Status: done (2026-12-14; SIG-01). Owner: maintainer.

## Context

Two `npm run check:fast` / `npm run check` runs reported negative sensor durations (`guardrails -1881ms`, `staged-ts-size -2243ms`). `scripts/check.ts` currently measures elapsed time as `Date.now() - start`, so a system wall-clock adjustment can produce a negative duration even when the check passes.

The preceding issue #269 follow-up also raised the outer timeout for the invariant-enforcement probe from 30 to 60 seconds. That probe launches multiple child processes; each child retains its existing 30-second timeout and assertions.

## Decisions

- Use Node's high-resolution `performance.now()` for elapsed check timing and round the non-negative duration to integer milliseconds. No behavior, timeout, or sensor gate changes.
- Keep the 60-second outer Vitest timeout for process-heavy invariant probes; preserve the 30-second per-child watchdog.
- Do not change `do-harness` concurrency or open an upstream issue: v0.11.0's official CLI docs say the default is sequential (`jobs = 1`), and closed upstream issue #65 already covers parallel sensor execution. The timeout was inside do-sift's test, not the upstream runner.

## Sources

- [Node.js `performance.now()`](https://nodejs.org/api/perf_hooks.html#performancenow): high-resolution timestamp relative to the current process start.
- [W3C High Resolution Time](https://www.w3.org/TR/hr-time-3/): monotonic high-resolution time model.
- [Vitest test timeout](https://vitest.dev/api/test#timeout): per-test timeout can be set independently.
- [do-harness v0.11.0 CLI reference](https://github.com/d-o-hub/do-harness/blob/v0.11.0/docs/cli.md#verify) and [issue #65](https://github.com/d-o-hub/do-harness/issues/65): sequential default and existing parallel-sensor feature.

## Tasks

| ID     | Task                                                                                                              | Method / gate                                                                  | Status |
| ------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------ |
| SIG-01 | Make check durations monotonic and stabilize the bounded invariant probe timeout without changing its assertions. | `vertical-event-slice`; `tests`, `evals`, `skills`, `feedback`, `verification` | done   |

## Ordered subtasks

1. Record negative-duration and test-timeout evidence; inspect the check runner and nested test deadlines.
2. Replace wall-clock elapsed-time measurement with monotonic timing; keep the outer test budget isolated from child-process timeouts.
3. Run the focused invariant probe, feedback, full check, and upstream verification; refresh global verification status on the final workspace.
4. Record evidence and close the task only with green gates.

## Acceptance

- `scripts/check.ts` reports non-negative integer durations when its fast/full checks run.
- The invariant-enforcement test passes with a finite 60-second outer deadline; each spawned policy process remains capped at 30 seconds, and all assertions remain unchanged.
- No do-harness sensor or concurrency configuration is weakened or changed; no upstream issue is created unless evidence changes the root-cause attribution.
- First-party feedback and full check pass; task-scoped upstream verification and final global verification status are fresh.

## Evidence

### SIG-01 evidence

Files: `scripts/check.ts`, `scripts/test/invariant-enforcement.test.ts`,
`.agents/skills/dev-signals/SKILL.md`, `CHANGELOG.md`,
`plans/099-check-timing-reliability.md`, and `plans/README.md`.

Commands and results:

- `npx vitest run scripts/test/invariant-enforcement.test.ts` — 10 passed with the 60-second outer budget; child-process timeout remains 30 seconds.
- `npm run check:fast` — all 11 steps passed; reported durations were non-negative.
- `npm run signals -- verify --set feedback` — green, all 11 sensors.
- `npm run check` — all 14 steps passed; reported durations were non-negative.
- `do-harness verify --only tests --record --task 18`, `--only evals`, and `--only skills` — pass.
- `do-harness verify --record --set verification --task 18 --jobs 1 --output /tmp/do-sift-plan099-task18-verification.json` — all 14 sensors passed.
- `do-harness task done 18` — pass.

Risks/open questions: No upstream issue filed. The do-harness v0.11.0 docs specify sequential execution by default, and upstream issue #65 already covers parallel execution. The timeout was local to the invariant probe; the outer budget is now 60 seconds and each child remains capped at 30 seconds. Final global freshness is refreshed after recording this evidence.
Status: done.
