---
name: dev-signals
description: Use for do-harness task receipts, guardrail sensors, signal sets, stale evidence, strikes and verification handoffs in do-sift.
---

# dev-signals

Development checks run as recorded, receipt-producing signals (plan 008,
ADR 0007; staleness per plan 010): "task done" claims cite dev-signal
status, not unverified memory. `npm run signals` is the enforced first-party
runner for hooks and CI; the upstream Rust `do-harness` CLI (ADR 0008,
`do-harness.toml`) runs the same sensors natively and keeps its own state.

## Procedure

1. After edits, run `npm run signals -- verify --set feedback` for the fast
   edit/fix loop. Name the set explicitly. Before claiming a task done or
   handing off, run `npm run signals -- verify --set verification` (all
   verification sensors through build), then
   `npm run signals -- status --set verification`, which must exit 0. The
   `release` set adds the release sensors for release gating only.
   `--only <sensor>` runs exactly one member of the chosen set: one `--only`
   per invocation, and it must belong to that set.
   If the `format` sensor fails, run `npx prettier --write` on the files you
   changed and re-verify — fix forward, never hand off red. Run checks on the
   supported Node runtime (`engines.node`; the Volta pin); when the host is
   older, use an official Node build. Without browser system libraries,
   `DO_SIFT_ALLOW_BROWSER_SKIP=1` skips only the two real-Chromium tests
   locally — CI still runs them, and the skip must never enter CI or config.
   After a plan status change or new plan file, run `npm run plan:status`;
   the `tests` sensor fails on a stale `docs/plan-status.md`.
2. Read `npm run signals -- status --set <set>`: each sensor is `green` (last
   recorded result passed and matches the current tree), `stale` (it passed,
   but the working tree changed since that receipt — rerun `verify` to
   refresh), `red` (failed/errored/halted), or `missing` (never run); halted
   sensors are listed separately. Exit code 0 only when everything is green —
   stale is not green.
3. Understand sets before believing a colour. Events carry the set that
   produced them (DSH-09). A pass from another set is not evidence for this
   one: only `skills` passing in `feedback` says nothing about `skills` in
   `verification`, which needs its own pass. A newer failure of a shared
   sensor blocks every set that contains it until each set has a new matching
   pass. Untagged legacy events still count. The fingerprint is per set, so
   a set-specific file edit makes only the affected sets stale.
4. Understand strikes: a sensor that fails or errors on 3 consecutive runs is
   halted — on later runs it is skipped and reported failed until its strikes
   are cleared. Strikes are global across sets, and a passing run resets the
   streak; an explicit `errors clear` is not a pass. When a `tests` sensor
   times out, inspect the named test and any nested child-process deadline
   separately from the harness run. If a test intentionally runs several
   bounded subprocesses, adjust only its finite outer test budget; preserve
   subprocess timeouts and assertions. Record a trace when the timeout recurs.
5. Cite receipts: `.do-harness/events.jsonl` is the append-only, hash-chained
   event log; `.do-harness/evidence.<set>.json` is the per-run receipt
   (per-sensor status, exit code, duration, output hash/tail, workspace
   fingerprint). Reference them in task evidence instead of restating results
   from memory.
6. Upstream `do-harness` (the Rust CLI). Identify what is installed with
   `do-harness version` and what is published with
   `gh api repos/d-o-hub/do-harness/releases/latest --jq .tag_name`; they can
   differ, and only the installed one runs. `--set` on `verify`/`status`
   defaults to `verification`, so always pass it. Keep the evidence artifact,
   written outside the checkout, distinct from the state database:
   ```sh
   task_id=<numeric ID from do-harness task add>
   receipt_dir=$(mktemp -d)
   do-harness verify --record --set verification --task "$task_id" \
     --output "$receipt_dir/verification.json" --strict
   do-harness status --set verification --evidence "$receipt_dir/verification.json"
   ```
   Use `feedback` in both places for the feedback set. Never write upstream
   JSON into `.do-harness/`: its schema differs from the first-party receipts
   and the default path would clobber the local one. Verify checksums and
   GitHub attestation when installing a release artifact, as `AGENTS.md`
   requires. `plans/methods.json` maps task gates to configured sensors.
   Record green runs only — a recorded FAIL bumps the 3-strike signature.
7. When adding or changing a sensor, keep `scripts/check.ts`,
   `scripts/dev-harness/sensors.ts`, `scripts/dev-harness/stale.ts` and
   `do-harness.toml` aligned; add freshness tests for its inputs and set
   membership. Include non-file inputs (staged Git-index metadata,
   environment thresholds) in the fingerprint, and test staged/unstaged
   changes and threshold changes.

## Rules

- Never clear a strike before fixing the cause: run
  `npm run signals -- errors clear --sensor <name>` only after the fix lands.
  Never weaken a sensor or edit its argv to make it pass.
- After `npm run hooks:install` (git config core.hooksPath .githooks),
  pre-commit runs the feedback set and pre-push runs the verification set; a
  red hook blocks the commit/push — fix the failure, do not bypass.
- A green status with stale sensors is a claim about the past, not the
  present: cite it only together with a rerun that covers the current tree.

## Rationalizations

- "Skills passed on feedback, so verification is basically green." No: the
  set differs and so does the fingerprint; run verification.
- "The receipt file is still there, so the evidence is fresh." A receipt from
  another set or an older tree is not evidence; check `status`, not presence.
- "The halt will clear itself on the next run." It will not: clear it only
  after the cause is fixed.

## Red Flags

- Claiming a task done from a partial green, a foreign set's pass, or a stale
  receipt.
- Clobbering `.do-harness/evidence.<set>.json` with upstream output, or
  passing a plan ID where `--task` wants the numeric ID.
- Re-running a sensor to "see if it passes now" without changing anything
  after a failure.
