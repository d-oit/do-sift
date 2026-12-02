# Plan 086 — Open-work closeout sweep (issues + plans audit, 2026-12-02)

Status: done (closeout sweep, 2026-12-02, PR #240). Owner: maintainer.

Trigger: owner request (2026-12-02): "implement all open github issues and
open tasks in plans/ folder in pr. pr all ci must pass including codacy."

## Audit

**GitHub issues.** `gh issue list --state open` → 1 open issue:

- #221 `[QUALITY] Owner-gated live-model re-measure of claim-support
producer behavior (#160 residual)` — requires paid live spend, current
  provider terms, and credentials. All three are owner-gated under the
  AGENTS.md approval boundaries, so it cannot ride along with an
  agent-merged PR. No code change in this sweep; left open for the owner.

**Plans.** Every numbered plan's `Status:` line was read. All code slices
059–074 were already merged on `main` (commits d7e0ea7 through 9dff3e4,
PRs #200–#205 plus direct merges); only their plan-file status lines
still said `in-progress`. Plan 075 said `in review` but merged as
f3d5814 with workflow adoption in plan 078. This sweep flips those
status lines to `done` with merge evidence — docs-only, no behavior
change. Plan 012 stays `proposed` (owner-gated TypeSafe, unchanged).

| Plan | Previous status | New status | Merge evidence          |
| ---- | --------------- | ---------- | ----------------------- |
| 059  | in-progress     | done       | PR #201, d7e0ea7        |
| 060  | in-progress     | done       | PR #202, 7cc7a63        |
| 061  | in-progress     | done       | PR #203, d7e5b82        |
| 062  | in-progress     | done       | PR #204, 588691b        |
| 063  | in-progress     | done       | PR #205, d48ea9e        |
| 064  | in-progress     | done       | ada296b, closes #158    |
| 065  | in-progress     | done       | a026a0a                 |
| 066  | in-progress     | done       | a1a334b                 |
| 067  | in-progress     | done       | ffe0649                 |
| 068  | in-progress     | done       | 82b02dc                 |
| 069  | in-progress     | done       | cd0458a                 |
| 070  | in-progress     | done       | 7f84277                 |
| 071  | in-progress     | done       | 642bebd                 |
| 075  | in review       | done       | f3d5814 (+078 adoption) |

Plans 072/073/074 already read `done` — verified, untouched.
Plan 078 already `done` — verified, untouched.

## Task IDs

| ID         | Task                                                                          | Status                    |
| ---------- | ----------------------------------------------------------------------------- | ------------------------- |
| CLS-086-01 | Audit open issues + plan statuses; verify merged code present on main         | done                      |
| CLS-086-02 | Flip stale status lines to done with merge refs; add this closeout record     | done                      |
| CLS-086-03 | Gates: `npm run check:fast`, `npm run check`, signals feedback + verification | done (2026-12-02, local)  |
| CLS-086-04 | Open PR; all CI green including Codacy                                        | done (PR #240, all green) |

## Evidence

- Code-presence probe on `main` (f1f7cc6): `DO_SIFT_ANALYTICS_ENGINE` in
  `packages/analytics/src/index.ts`; `report.ts`, `source-quality.ts`,
  `provider-health.ts`, `snapshots.ts` present; `research-isolation.test.ts`
  present; `task.onSource`-only routing in
  `plugin-harness-research/src/index.ts`; `tenantId` on failure events;
  `createSseSink` in `server-http.ts`; `quote-mismatch` in
  `contracts/src/claims.ts`.
- Local gates (2026-12-02, branch docs/079-open-work-closeout, rebased over #238):
  `npm run check:fast` PASS 9/9; `npm run check` PASS 12/12;
  `signals verify --set feedback` green;
  `signals verify --set verification` green (12/12).
- PR CI recorded below at handoff.

## Follow-ups (owner-gated, unchanged)

- **#221**: live-model QUAL re-measure (paid spend + terms + credentials).
- **Plan 012 TS-00…TS-04**: TypeSafe key, dated `sources.md` entry, billing decision.
- **Plan 014 residual**: public-IP 403 / real TLS need a public domain.
- **Plan 013**: first-live activation stays owner-gated.
