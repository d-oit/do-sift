# Plan 137 — Opt-in scrim BrowserDriver spike

Status: done (2027-01-01; SCRIM-01). Owner: agent.

## Context

Optional use of `d-oit/scrim` as a browser driver was analyzed on 2027-01-01.
The existing harness contract (`BrowserDriver`) requires typed input with a
per-keystroke delay, pixel scrolling, and optional profile sessions. Scrim
v0.3.1 documents `fill`, `press`, `scroll`, `serve`, and `--session`, but its
exact behavior against those requirements was unverified.

This was a `spike-runner` investigation. Code stayed in the gitignored
`.spikes/` directory and did not enter `packages/`, `scripts/`, or `apps/`.
Playwright remains the default driver.

## Hypothesis and uncertain points

A `ScrimDriver` that implements the existing `BrowserDriver` interface can be
opt-in without changing the harness contract or making Playwright non-default.
The spike tested four points with real-binary probes:

1. **Paced typing:** `type(selector, text, perKeystrokeMs)` can enter text
   character by character with the requested delay and keep the DOM-level
   credential refusal.
2. **Pixel scrolling:** `scrollBy(px)` can move the viewport by `px`.
3. **Profile sessions:** a user-supplied directory can keep session state
   (cookies/storage) across driver launches.
4. **Consent retry control:** the automatic Google/YouTube consent-cookie
   retry can be disabled or controlled through scrim configuration.

## Tasks

| ID       | Task                                                                                                | Method / gate                 | Status |
| -------- | --------------------------------------------------------------------------------------------------- | ----------------------------- | ------ |
| SCRIM-01 | Run a real-binary ScrimDriver spike against the four BrowserDriver contract points; record findings | `spike-and-resolve`; `policy` | done   |

## Findings

| Point                 | Result   | What the probe showed                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Paced typing          | works    | `ScrimDriver.type` sent one page call per character with `perKeystrokeMs` between calls. "hello" produced value `hello`, five each of `keydown`/`keypress`/`input`/`keyup`, and 183 ms total for a 160 ms minimum (input spacing 41, 41, 41, 43 ms). Password and `autocomplete="cc-number"` fields were refused; the password value stayed empty. This uses synthetic DOM events (`isTrusted=false`), not native browser keystrokes. |
| Pixel scrolling       | works    | `ScrimDriver.scrollBy` used `window.scrollBy(0, px)`. Positions were 250, 550, then 450 after `-100`. Scrim has no layout, so this is a simulated scroll position with scroll events, not a laid-out viewport with clamping.                                                                                                                                                                                                          |
| Profile sessions      | works    | A scrim `--session` directory kept the `sid=abc123` cookie and `localStorage` value `persisted` across two driver launches. The directory held `state.json` and `blobs/`. It is scrim's own session format, not a Chromium/Playwright profile, and there is no interactive login screen.                                                                                                                                              |
| Consent retry control | does not | A local HTTP endpoint that redirected to `https://consent.youtube.com/ml` received two requests in every run: default environment, `SCRIM_CONSENT_COOKIES=off` (no cookie pairs), and empty `SCRIM_CONSENT_COOKIES`. Scrim always retries the original URL once on a consent-host redirect. The variable changes cookie values only; no value disables the retry.                                                                     |
| Harness integration   | works    | A real `createBrowserHarness` run with navigate, type, scroll 250px, scroll 300px, and click completed with all five actions allowed. Final state: value `hello`, `window.scrollY` 550, clicked marker `yes`. No harness contract change was needed.                                                                                                                                                                                  |

The consent retry finding above describes scrim v0.3.1. PR #18 adds
`SCRIM_NO_CONSENT_RETRY=1` in `d-oit/scrim`, which clears the blocker there.

## Decision

Do not add a production scrim driver yet without owner approval. Three points
fit behind the existing interface. The consent retry blocker is cleared in
`d-oit/scrim` PR #18, which adds a retry off-switch (see below). A scrim driver
still needs two documented limitations before a slice: typed input uses
synthetic events, and profile sessions are scrim session directories rather
than existing browser profiles. If the owner accepts those limits, a follow-up
vertical slice can add `ScrimDriver` as an explicit opt-in while keeping
Playwright the default.

## Evidence

Files (spike, removed after recording): `.spikes/scrim-driver/scrim-driver.ts`,
`.spikes/scrim-driver/probe.ts`, `.spikes/scrim-driver/bin/scrim`,
`.spikes/scrim-driver/findings.json`. Durable files:
`plans/137-scrim-browser-driver-spike.md`, `docs/plan-status.md`.

- Pinned asset: `scrim-0.3.1-linux-x86_64.tar.gz` SHA256
  `756dbe631ab87aea558195a2174c5a613e33799d875d5921aeac02db50551f90` verified
  with `sha256sum -c` → `OK`; `.spikes/scrim-driver/bin/scrim --version` →
  `scrim 0.3.1`.
- Runtime: Node `v26.15.0`, platform `linux`, arch `x64`; `npm ci` → pass
  (235 packages).
- Probe command: `node node_modules/tsx/dist/cli.mjs .spikes/scrim-driver/probe.ts`
  → exit 0. Results are recorded in the table above and were written to
  `.spikes/scrim-driver/findings.json` before cleanup.
- `npm run plan:status` → written/current plan index (run after this plan row
  was added).
- `npm run check:fast` → PASS (11/11: prettier, eslint, typecheck, policy,
  staged-ts-size, tenant-scope, guardrails, skills, governance, links, deps).
- Scratch files deleted after recording findings.

## Upstream patch validation (2027-01-01)

- Applied the consent-retry switch draft to a scratch clone at
  `.spikes/scrim-upstream` (scrim v0.3.1, commit `fa7cce2`).
- Added a test-only `ENV_LOCK` to serialize tests that read or change environment
  variables. This fixed a race between the existing
  `apply_consent_cookies_sets_youtube_and_google` test and
  `consent_cookies_env_overrides_default`.
- `cargo fmt --manifest-path scrim/Cargo.toml -- --check` → pass.
- `cargo build --locked --manifest-path scrim/Cargo.toml` → pass.
- `cargo test --locked --manifest-path scrim/Cargo.toml` → 21 passed, 0 failed,
  including the three new consent redirect tests and the environment switch
  check.
- Updated draft patch `.spikes/scrim-consent-retry.patch` (223 lines; 3 files:
  `README.md`, `scrim/src/main.rs`, `scrim/src/net.rs`).
- Toolchain: Rust 1.101.0 installed under `/tmp`. No do-sift source changed.
- Issue: https://github.com/d-oit/scrim/issues/17. Pull request:
  https://github.com/d-oit/scrim/pull/18 (`fix/consent-retry-switch`).
  The patch is not submitted to `strelov1/scrim` upstream.
- Final consent switch behavior: `SCRIM_NO_CONSENT_RETRY=1` (trimmed value
  `1`) disables automatic Google/YouTube consent-cookie retries. `0`, empty,
  whitespace-only, and other values keep the retry enabled. Both `Net::new`
  and `Net::with_proxy` honor the switch.
- Fix commit: `f8a7477c6ee17b30ebb69b451b8ed78d6b0b8e0d` addressed both PR Lens
  comments. Local `cargo fmt` and `cargo test` passed (21 passed, 0 failed).
  Both PR Lens threads are resolved.
- PR #18 merge commit:
  `0049b4e6b08343b57c99f6c3d71aaf167af2c58c` (merged 2027-01-01T17:20:11Z
  into `d-oit/scrim` `main`).
- `main` CI on the merge commit passed. Nix succeeded (Lint GitHub Actions
  workflows, `x86_64-linux` build/test, and packaged CLI). CodeQL succeeded
  (`actions`, `javascript-typescript`, `python`, and `rust`).
- Blocker status: the consent retry blocker is cleared in `d-oit/scrim`.
  The switch is not yet in `strelov1/scrim` upstream or release v0.3.1.

Risks/open questions:

- The spike ran only on Linux x86_64 with scrim v0.3.1. No production code
  changed, and Playwright remains the default.
- Synthetic typing may not satisfy sites that require trusted keyboard events.
- A scrim session directory cannot reuse an existing Chromium login profile.
- Automatic consent retry was a policy blocker in scrim v0.3.1. The blocker
  is cleared in `d-oit/scrim` by PR #18, but upstream `strelov1/scrim` and
  release v0.3.1 do not have the switch yet. Using a scrim build with the
  switch still needs the owner's policy decision.
