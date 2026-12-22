# CI failure triage

How to classify a CI failure in this repository and decide the next action.
The advisory classifier lives in `scripts/ci-diagnostics.ts`
(`classifyFailure`); this document owns the policy.

## Taxonomy

| Category                | Typical evidence                                                         | Next action                                       | Retry?            |
| ----------------------- | ------------------------------------------------------------------------ | ------------------------------------------------- | ----------------- |
| `test-regression`       | `AssertionError`, failing vitest suite on an unchanged environment       | Fix the code or fixture; never retry into a pass  | never             |
| `dependency-resolution` | `npm error`, `ERESOLVE`, `ETARGET`, registry 404/403 during install      | Check lockfile/manifest agreement; fix the pin    | once, after a fix |
| `native-install`        | `node-gyp`, `prebuild-install`, missing prebuilt binary for the platform | Check the pinned version's platform support       | once, after a fix |
| `external-provider`     | Network error inside a live-provider step, provider rate limit (429)     | Record the outage; rerun the scheduled job later  | only on schedule  |
| `runner-infrastructure` | Runner loss, transport reset with no provider involved                   | One bounded retry; keep the first failure visible | once, bounded     |
| `unknown`               | Nothing above matched                                                    | Read the raw step log before deciding             | never             |

## Rules

1. **A deterministic test failure is never retried into a pass.** A retry is
   allowed only for the `dependency-resolution`, `native-install`,
   `external-provider`, and `runner-infrastructure` classes, at most once per
   failed job, and the first failure stays visible in the job summary.
2. **Classifications are advisory.** `classifyFailure` matches keywords in the
   failing step's name and sanitized error text; it can mislabel an unusual
   failure. The raw step log always wins over the suggestion.
3. **No secret-bearing material in diagnostics.** Error excerpts pasted into
   issues or summaries must be sanitized: no tokens, cookies, headers, or
   environment dumps (see "Approval boundaries" in `AGENTS.md`).
4. **Live-provider failures stay separated from merge gates.** A scheduled
   live job failing is an operational event, never a reason to convert a
   deterministic gate into a passing one or vice versa.

## Automated capacity retry (issue #311)

`check (macos, fast + analytics)` is sometimes cancelled by the hosted macOS
fleet **before its first step runs** (`conclusion: cancelled`, `steps: []`,
every other job green, `verify-gate` `failure`). That is
`runner-infrastructure` in the table above, and it is the one class this
repository retries without a human: `.github/workflows/ci-auto-retry.yml` runs
on the `ci` workflow's completion and on a scheduled sweep, and delegates the
whole decision to `scripts/ci-auto-retry.ts` (`decideRetry`).

The classifier qualifies a run only when all of these hold, and otherwise
refuses it with a logged reason:

- the run is `completed`/`failure` in this repository, its head lives in this
  repository (a fork head is never retried), and it is either this
  repository's own `push` to `main` or a `pull_request` run;
- it is the newest CI run for its head SHA, and neither the run nor any job has
  spent more than `MAX_RETRIES` (5) attempts, so the loop terminates. The
  ceiling covers a capacity window rather than a single attempt: run 51141994504
  queued the macOS job four times over an hour on 2026-12-22 (18:55, 19:11,
  19:26, 19:46 UTC) with no runner ever assigned, and a single retry left it
  red until a human reran it;
- the only non-success jobs are exactly one `check (macos…)` job that is
  `cancelled` with an empty `steps` array, plus `verify-gate` `failure`. A
  genuinely failed job, and a cancellation after steps executed (a superseded
  run), never match.

On a match it reruns the failed jobs (`gh run rerun <id> --failed`, falling back
to a whole-run rerun when GitHub refuses the job-level form) so `verify-gate`
re-evaluates. An unreadable Actions API fails closed: nothing is rerun and the
retry job goes red, because an unknown state is never assumed transient. The
macOS check itself is never waived — capacity is retried, not bypassed.

## Required-check audit

The merge-gating check names and this document's inventory must not drift.
After any workflow rename or job restructure, run the audit and update the
inventory here:

```bash
gh api repos/d-oit/do-sift/actions/workflows --jq '.workflows[].name'
gh api repos/d-oit/do-sift/branches/main/protection --jq '.required_status_checks'
```

An owner must verify both outputs: the required contexts still match job
names in `.github/workflows/*`, and the ruleset/branch-protection settings
themselves are repository-settings actions owned by the maintainer (see
"Approval boundaries" in `AGENTS.md`) — this document never claims they are
active.
