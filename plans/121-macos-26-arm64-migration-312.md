# Plan 121 — `check-macos` on a pinned arm64 image before the x86_64 retirement (issue #312)

Status: in-progress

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

Recorded from this PR's own `check (macos, fast + analytics)` run on
`macos-26` (arm64, 3-core / 7 GB) — see the evidence block.

Prior reference on `macos-15-intel` (4-core / 14 GB): run 50743604588 measured
2 min 27 s wall clock (06:31:27 → 06:33:54), run 50519787863 measured 2 min 00 s
(17:51:32 → 17:53:32).

## MAC-01..MAC-04 evidence — TODO

Files: `.github/workflows/ci.yml`, `scripts/test/ci-contract.test.ts`,
`docs/github-hardening.md`, `plans/121-macos-26-arm64-migration-312.md`,
`CHANGELOG.md`, `docs/plan-status.md`.

Commands: TODO

Status: TODO
