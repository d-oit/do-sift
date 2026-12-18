---
name: dev-signals
description: run and interpret do-sift's dev-signal harness — sensors, signal sets, strikes, staleness — and record evidence before task handoffs.
---

# dev-signals

Development checks run as recorded, receipt-producing signals (plan 008,
ADR 0007; staleness per plan 010): "task done" claims cite dev-signal
status, not unverified memory.

## Procedure

1. After edits, run `npm run signals -- verify --set feedback` for the fast
   edit/fix loop. Before claiming a task done or handing off, run the
   `verification` set (all configured verification sensors through build).
   The `release` set adds the release sensor for release gating only. If the
   `format` sensor fails, run `npx prettier --write` on the files you changed
   and re-verify — fix forward, never hand off red. Run checks on the
   supported Node runtime (`engines.node`; the Volta pin); when the host is
   older, use an official Node build. Without browser system libraries,
   `DO_SIFT_ALLOW_BROWSER_SKIP=1` skips only the two real-Chromium tests
   locally — CI still runs them, and the skip must never enter CI or config.
   After a plan status change or new plan file, run `npm run plan:status`;
   the `tests` sensor fails on a stale `docs/plan-status.md`. When adding or changing
   a sensor, keep `scripts/check.ts`, `scripts/dev-harness/sensors.ts`, and
   `scripts/dev-harness/stale.ts` aligned; add freshness tests for its inputs
   and set membership. Include non-file inputs (e.g. staged Git-index metadata
   or environment thresholds) in the fingerprint, and test staged/unstaged
   changes and threshold changes. When using upstream `do-harness`, scope
   `--record` to the numeric task ID returned by `do-harness task add`; the
   stable plan ID is descriptive metadata, not the database key.
2. Read `npm run signals -- status`: each sensor is `green` (last recorded
   result passed and matches the current tree), `stale` (it passed, but the
   working tree changed since that receipt — rerun `verify` to refresh),
   `red` (failed/errored/halted), or `missing` (never run); halted sensors
   are listed separately. Exit code 0 only when everything is green — stale
   is not green.
3. Understand strikes: a sensor that fails or errors on 3 consecutive runs is
   halted — on later runs it is skipped and reported failed until its strikes
   are cleared. A passing run resets the streak.
   When a `tests` sensor times out, inspect the named test and any nested
   child-process deadline separately from the harness run. If a test
   intentionally runs several bounded subprocesses, adjust only its finite
   outer test budget; preserve subprocess timeouts and assertions. Record a
   trace when the timeout recurs.
4. Cite receipts: `.do-harness/events.jsonl` is the append-only, hash-chained
   event log; `.do-harness/evidence.<set>.json` is the per-run receipt
   (per-sensor status, exit code, duration, output hash/tail, workspace
   fingerprint). Reference it in task evidence instead of restating results
   from memory. Partial reruns: `npm run signals -- verify --only <sensor>`
   refreshes one sensor (it must belong to the chosen set).
5. The upstream Rust `do-harness` CLI (ADR 0008; `do-harness.toml`) runs the
   configured sensors. `v0.8.0` was latest on 2026-12-07; verify the current
   release against `AGENTS.md` before use.
   `do-harness verify --record --set <feedback|verification> --task <ID> --output <file>`,
   `do-harness status --set <set> --evidence <file>`, `doctor`. Keep upstream
   evidence output outside `.do-harness/`: upstream and first-party schemas
   differ, and the default output path overwrites the local receipt. Upstream
   state is separate; `npm run signals` remains the enforced receipt path.
   Verify checksums and GitHub attestation when installing a release artifact,
   as `AGENTS.md` requires. `plans/methods.json` maps task gates to configured
   sensors. Record green runs only — a recorded FAIL bumps the 3-strike
   signature.

## Rules

- Never clear a strike before fixing the cause: run
  `npm run signals -- errors clear --sensor <name>` only after the fix lands.
  Never weaken a sensor or edit its argv to make it pass.
- After `npm run hooks:install` (git config core.hooksPath .githooks),
  pre-commit runs the feedback set and pre-push runs the verification set; a
  red hook blocks the commit/push — fix the failure, do not bypass.
- A green status with stale sensors is a claim about the past, not the
  present: cite it only together with a rerun that covers the current tree.
