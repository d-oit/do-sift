# Plan 088 — consolidate macOS CI runner demand (PR #244)

Status: done (2026-12-02, PR #244 merged as 2672c42). Owner: maintainer.

## Context

PR #244's dependency change updates only the lockfile entry for `ws`.
Its Linux Node 24/26, Windows, container, and non-macOS analytics jobs
passed. In the first CI attempt, both independent macOS jobs were cancelled
after waiting without a runner (`runner_id: 0`, no steps or job logs), and
the aggregate `verify-gate` correctly failed because required jobs did not
succeed. A subsequent attempt obtained a macOS runner for fast verification
while the separate macOS analytics job remained queued.

GitHub's Actions limits documentation lists a shared maximum of five
concurrent macOS jobs for standard Free/Pro/Team runners and notes that
macOS jobs may take longer to start during periods of high demand:
https://docs.github.com/en/actions/reference/limits

## Tasks

| ID     | Task                                                                                                                             | Status |
| ------ | -------------------------------------------------------------------------------------------------------------------------------- | ------ |
| MCR-01 | Combine macOS fast verification and analytics tests in one required job, removing the separate macOS analytics matrix allocation | done   |
| MCR-02 | Extend the CI contract test and update the required-check inventory so both suites remain mandatory                              | done   |

## Acceptance

- `npm run verify:fast` still runs on macOS.
- `npx vitest run packages/analytics/test` still runs on macOS.
- Linux Node 24/26 and Windows Node 24 analytics coverage remains.
- `verify-gate` still requires every deterministic job to conclude
  `success`; cancelled, skipped, or failed jobs are never green.
- The CI contract fails if either macOS suite is removed or a second
  standalone macOS runner is introduced.

## Evidence

- PR #244 MERGED as 2672c42; `gh pr view 244` statusCheckRollup all SUCCESS: `check (linux, node 24/26)`, `analytics (ubuntu 24/26 + windows 24)`, `check (windows, build + fast)`, `container (build + smoke)`, `check (macos, fast + analytics)`, `verify-gate`, Codacy, CodeQL, Analyze.
- Local (2026-12-02, main @ 2672c42): `npx vitest run scripts/test/ci-contract.test.ts` 17/17 PASS; `npm run policy` PASS (6 checks, 0 findings); `npm run check:fast` PASS 9/9.

## Risks / open questions

This reduces this workflow from two independent macOS runner requests to
one; it cannot guarantee GitHub-hosted runner availability during a wider
service or capacity incident. The required gate deliberately remains red
when a required runner never starts.
