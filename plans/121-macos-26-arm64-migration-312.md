# Plan 121 — `check-macos` on a pinned arm64 image before the x86_64 retirement (issue #312)

Status: done

Owner: maintainer (workflow change, see "Approval boundaries" in `AGENTS.md`).
Method: `vertical-event-slice`.

## Context

`check-macos` pinned `macos-15-intel` on purpose: the comment in `ci.yml` named
the documented Intel macOS 15 image and its larger 4-core / 14-GB
specification. That label has an announced end date
(actions/runner-images#13045): it runs until **August 2027**, and it is the last
x86_64 image Actions will offer. When the label disappears the job cannot find
a runner and `verify-gate` goes red on a fixed date — a planned two-line
migration becomes an unplanned outage.

Facts re-read on 2026-12-22 from the official sources:

- `docs.github.com/en/actions/reference/runners/github-hosted-runners`: macOS
  arm64 standard runners are **3-core (M1) / 7 GB**, labelled `macos-latest`,
  `macos-15`, `macos-26`, `xcode-27`; the Intel runners are **4-core / 14 GB**,
  labelled `macos-15-intel`, `macos-26-intel` (and the `-large` tier).
- `actions/runner-images` README: `macos-26` and `macos-latest` are the macOS 26
  **arm64** image; `macos-26-intel`, `macos-15-intel` and the `-large` tier are
  x86_64.
- The upstream announcement (actions/runner-images#13045): `macos-15-intel` is
  available until **August 2027**, after which x86_64 is unsupported on GitHub
  Actions.

Two decisions follow, and the issue asks for them separately:

1. **Label.** Pin `macos-26` — the newest documented arm64 image, pinned rather
   than `macos-latest` (that label migrates underneath the workflow, which is
   the concern the original pin protected). No larger-runner tier is bought: the
   standard arm64 specification ran this suite well inside the existing
   `timeout-minutes: 30` (measurement below), so the paid tier would buy nothing.
2. **Architecture.** x86_64 is not a product-weight target: the shipped
   artifacts are platform-independent JS plus per-platform prebuilt native
   binaries, and the native build paths are exercised by `check` (linux),
   `check-windows` and `container`. Adding a second Intel macOS job would
   double macOS runner demand against the documented 5-concurrency cap to
   protect coverage that cannot outlive August 2027 — so the matrix stays one
   macOS job, now arm64.

## Tasks

| ID     | Task                                                                                                                                                        | Status |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| MAC-01 | Re-measure the `fast + analytics` suite on `macos-26` (arm64) and record the job's wall-clock numbers in this plan; re-check `timeout-minutes` against them | done   |
| MAC-02 | Switch `check-macos` to the pinned `macos-26` arm64 label with the decision recorded in the workflow comment                                                | done   |
| MAC-03 | `scripts/test/ci-contract.test.ts`: pin the new label, and refuse a drift back to `macos-latest` or an x86_64 (`-intel`) image                              | done   |
| MAC-04 | `docs/github-hardening.md` note, plan/CHANGELOG bookkeeping and `docs/plan-status.md` regeneration                                                          | done   |

## Acceptance

- `check-macos` runs on a pinned, supported arm64 image — not `macos-latest`,
  not an x86_64 label — and `verify-gate` still needs it.
- The `fast + analytics` suite passes on the standard arm64 specification, and
  the measured duration is recorded with the `timeout-minutes` it justifies.
- The x86_64 decision is recorded rather than implied.

## Measurement

Re-measured from this PR's own `check (macos, fast + analytics)` run on
`macos-26` (arm64, 3-core / 7 GB), run 51096338453, job 157779433372 — and the
Intel reference from the same job on the image being retired:

| Image                     | Spec           | Job wall clock | `npm ci` | `verify:fast` | analytics suite |
| ------------------------- | -------------- | -------------- | -------- | ------------- | --------------- |
| `macos-26` (arm64)        | 3-core / 7 GB  | 38 s           | 5 s      | 15 s          | 1 s             |
| `macos-15-intel` (x86_64) | 4-core / 14 GB | 2 m 21 s       | 46 s     | 45 s          | 4 s             |

The Intel reference is run 50743604588 / job 157760683722 (06:31:27 → 06:33:54,
`npm ci` 06:32:05 → 06:32:51, `verify:fast` 06:32:51 → 06:33:36, analytics
06:33:36 → 06:33:40); run 50519787863 measured the same job at 2 m 00 s.

So the smaller arm64 specification is **not** a constraint for this suite: the
whole job is faster than it was on the larger x86_64 runner, which settles the
"does the analytics suite need the bigger spec" question in the issue and rules
out a paid larger-runner tier. `timeout-minutes` drops from 30 to 15 — about
23x the measured job, enough for a cold npm cache and a slow instance, and a
hung job now fails the gate in half the time. Queue time is not part of
`timeout-minutes`, so this does not interact with the capacity cancellations
plan 120 retries.

## MAC-01..MAC-04 evidence — 2026-12-22

Files: `.github/workflows/ci.yml` (`runs-on: macos-26`, `timeout-minutes: 15`
and the recorded decision), `scripts/test/ci-contract.test.ts`,
`docs/github-hardening.md`, `plans/121-macos-26-arm64-migration-312.md`,
`CHANGELOG.md`, `docs/plan-status.md`.

Commands:

- `npx vitest run scripts/test/ci-contract.test.ts scripts/test/ci-auto-retry.test.ts`
  → 37 passed (the contract test pins `macos-26` and refuses a drift back to
  `macos-latest` or an `-intel` label).
- `npm run check:fast` → green (11/11 sensors).
- `npm run plan:status` → regenerated `docs/plan-status.md`.
- CI on this PR: `check (macos, fast + analytics)` green on `macos-26` in 38 s,
  `verify-gate` green. The measurement above is that run.

Risks/open questions:

- The pinned `macos-26` label is itself a moving image within a major version
  (weekly image updates), which is the intended trade: an explicit, supported
  image whose OS major version cannot change under the workflow without a diff.
  When macOS 27 ships, the same rule applies — move to the new pinned label
  deliberately rather than to `macos-latest`.
- x86_64 macOS is no longer covered by hosted CI from this change onward. That
  coverage could not have outlived August 2027 in any case; if an Intel-only
  defect is ever suspected, the local `npm run verify` on an Intel Mac is the
  available path.

Status: done
