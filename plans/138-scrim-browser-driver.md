# Plan 138 — Opt-in ScrimDriver slice (plan 137 follow-up)

Status: done (2027-01-01; SCRIM-02). Owner: agent. Method:
`vertical-event-slice`; gates: `tests`, `policy`, `verification`.

## Context

Plan 137 (`plans/137-scrim-browser-driver-spike.md`) proved that `d-oit/scrim`
can sit behind the existing `BrowserDriver` seam. A real harness run passed
navigate, type, scroll, and click without a contract change.

The consent retry blocker is cleared in `d-oit/scrim`. PR #18 (merge commit
`0049b4e6b08343b57c99f6c3d71aaf167af2c58c`) adds `SCRIM_NO_CONSENT_RETRY=1`.
The trimmed value `1` disables automatic Google/YouTube consent-cookie retries.
`0`, empty, whitespace-only, and other values keep retries on. Both `Net::new`
and `Net::with_proxy` honor the switch.

The switch is not in `strelov1/scrim` upstream or release v0.3.1 yet. This
slice requires a `d-oit/scrim` build at or after that merge.

This slice adds the production opt-in driver. Playwright stays the default.
The browser harness contract does not change.

## Open limits

Both limits from plan 137 stay open. The slice must record them in the plan,
code comments, and user docs. It must not hide them as resolved behavior.

1. **Typing uses synthetic DOM events.** `ScrimDriver.type` sends one page call
   per character. Each call dispatches `keydown`, `keypress`, `input`, and
   `keyup` events with `isTrusted=false`. It sets the DOM value directly. This
   is not native browser keystrokes. Sites that require trusted keyboard events
   may reject or ignore the input. Pacing uses `perKeystrokeMs`, but it does not
   make the events trusted.
2. **Profile sessions use scrim session directories.** `profileDir` maps to a
   scrim `--session` directory with `state.json` and `blobs/`. It is not a
   Chromium or Playwright profile. It cannot reuse an existing logged-in browser
   profile. Scrim's session interface has no interactive login screen. This
   slice runs one `scrim --session` process per action in profile mode, so it
   will likely be slower than the fresh `serve` session; this slice does not
   benchmark it.

## Scope and decisions

- Add `ScrimDriver` and `ScrimDriverOptions` in
  `packages/browser-driver/src/scrim.ts`. Require `scrimPath`. Accept optional
  `profileDir`, `env`, and `timeoutMs`. Reuse `CredentialTypingError` from the
  package root so `instanceof` works for both drivers; move the class to a
  shared file if needed.
- Add a `launchBrowserDriver` factory in
  `packages/browser-driver/src/index.ts`. A missing driver option launches
  Playwright. Only an explicit `{ driver: "scrim", scrim: { scrimPath, ... } }`
  selects scrim. Do not auto-detect binaries or read a driver from environment
  variables. Do not fall back from scrim to Playwright.
- Fresh sessions spawn one `scrim serve` process and send JSON-line requests
  with IDs and a per-command timeout. `close()` sends `quit` and uses a kill
  fallback.
- Profile sessions call `scrim --session <profileDir> <command>` for `goto`,
  `eval`, `url`, and `click`. Do not assume `serve` supports `--session`.
- Build the child environment from `process.env`, apply caller `env`, then force
  `SCRIM_NO_CONSENT_RETRY=1`. A caller cannot turn retries back on. Apply this
  in both fresh and profile modes.
- Driver methods: `navigate` sends `goto`; `click` sends `click` with a CSS
  locator; `scrollBy` runs `window.scrollBy(0, px)` through page eval; `type`
  inspects the real element, refuses credentials with the same DOM checks and
  `CredentialTypingError` as `PlaywrightDriver`, then sends one page eval per
  character with `perKeystrokeMs` between calls; `close` stops the child
  process. Missing elements and scrim `ERR:` results throw.
- Keep site policy in the harness. The driver is policy-free by design (R-10).
  Do not change harness timing, limits, guardrails, site-access policy, deny
  lists, or INV-004. Do not add stealth flags, fingerprint shaping, user-agent
  changes, CAPTCHA handling, or credential bypass. `createBrowserHarness`
  remains the only documented execution path.
- Add no dependency and no binary download. Tests use a local fake
  child-process transport for normal CI and an optional real scrim binary path.
  Do not wire the driver into `apps/server` or plugin config; there is no
  production browser harness call site today.
- Update the doc comments in `packages/browser-driver/src/index.ts` and the new
  `scrim.ts`. Add a short "Browser drivers" section to `docs/guardrails.md`.
  State the opt-in config, the default, the required `d-oit/scrim` build, and
  both open limits.

## Tasks

| ID       | Task                                                                                                                                                                             | Method / gate                                             | Status |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------ |
| SCRIM-02 | Add the opt-in ScrimDriver and default-Playwright factory; cover driver behavior, credential refusal, consent env, and harness integration with tests; document both open limits | `vertical-event-slice`; `tests`, `policy`, `verification` | done   |

## Acceptance

- `ScrimDriver` implements all `BrowserDriver` methods and `close()`. The
  package exports `ScrimDriver`, `ScrimDriverOptions`, `launchBrowserDriver`,
  `PlaywrightDriver`, and one shared `CredentialTypingError`.
- `launchBrowserDriver()` and `{ driver: "playwright" }` launch Playwright.
  Scrim launches only with explicit `{ driver: "scrim", scrim: ... }` or
  `ScrimDriver.launch`. Missing `scrimPath` or an unavailable binary throws; it
  does not fall back to Playwright.
- On a local fixture through `createBrowserHarness` with strict site policy,
  the driver completes navigate, type, scroll, and click. Credential fields
  (`input[type=password]`, credential `autocomplete`, credential-shaped
  name/id/label/selector) throw `CredentialTypingError` and leave the value
  unchanged.
- Tests prove `type` sends one page call per character, preserves
  `perKeystrokeMs` spacing, and emits the four DOM event types. Tests pin that
  the events are synthetic (`isTrusted=false`) and that both open limits are
  documented.
- Tests prove every scrim child process gets `SCRIM_NO_CONSENT_RETRY=1` in both
  `serve` and `--session` modes. Caller env cannot override it. Tests do not
  assert retry behavior against an old binary.
- `close()` stops the `serve` child process; no child process is left running.
- `npm run policy` passes with no new findings. `npm run check:fast` passes.
  `npx vitest run packages/browser-driver` passes. A real-binary e2e run using
  `DO_SIFT_SCRIM_PATH` passes on Linux x86_64 when a `d-oit/scrim` build with
  PR #18 is available; without the path, the fake-transport tests still cover
  the driver and the e2e test skips with an explicit message.
- Real-binary e2e, when run, reaches value `hello`, `scrollY` 550, and clicked
  marker through the harness. Profile mode keeps a cookie and `localStorage`
  across two launches. Site policy still denies denied hosts before navigation.
- No changes to `packages/plugins/plugin-harness-browser/src/index.ts`,
  guardrails, deny lists, or INV-004. No stealth patterns are added. Playwright
  remains the default and its existing tests pass unchanged.
- Docs state the required `d-oit/scrim` build (merge
  `0049b4e6b08343b57c99f6c3d71aaf167af2c58c`), that upstream v0.3.1 lacks the
  switch, and both open limits.

## Evidence

### SCRIM-02 evidence — 2027-01-01

Files:

- `packages/browser-driver/src/credentials.ts` (new): shared
  `CredentialTypingError` and DOM-level credential refusal for both drivers.
- `packages/browser-driver/src/scrim.ts` (new): opt-in `ScrimDriver` with
  `serve` and `--session` transports, forced `SCRIM_NO_CONSENT_RETRY=1`, paced
  synthetic typing, and documented limits.
- `packages/browser-driver/src/index.ts`: Playwright remains the default;
  `launchBrowserDriver` selects scrim only on explicit
  `{ driver: "scrim", ... }`; shared credential guard reused.
- `packages/browser-driver/test/scrim-driver.test.ts` (new): 8 tests covering
  protocol, env forcing, timeout, close, credential refusal, synthetic typing
  events, and profile mode with a fake child-process transport.
- `packages/browser-driver/test/browser-driver-factory.test.ts` (new): 4 tests
  covering default Playwright, explicit scrim selection, no fallback, and one
  shared `CredentialTypingError` class.
- `packages/browser-driver/test/scrim-driver.e2e.test.ts` (new): 2 tests gated
  by `DO_SIFT_SCRIM_PATH`; local loopback harness run, credential refusal,
  policy denials, synthetic `isTrusted=false` events, and profile persistence.
- `docs/guardrails.md`: new "Browser drivers" section with the opt-in rule,
  PR #18 build requirement, and both open limits.
- `CHANGELOG.md`, `plans/README.md`, `docs/plan-status.md`.

Binary used for the real-binary e2e: local debug build from `d-oit/scrim`
PR #18 commit `f8a7477c6ee17b30ebb69b451b8ed78d6b0b8e0d` (merge
`0049b4e6b08343b57c99f6c3d71aaf167af2c58c`), `scrim 0.3.1`, SHA256
`2c329ccf00c8850545906ccd4c4fd4039b5578837ee3cabae45492ed95d3796e`, built with
`cargo build --locked`, kept at `/tmp/scrim-pr18/scrim` outside the repo. The
gitignored `.spikes` source clones were removed after the build so the policy
scanner does not see their Python files; the binary is not committed or
downloaded by tests.

Commands:

- `npm run policy` → first run failed on Python files inside the gitignored
  `.spikes` scrim source clones; after removing the scratch clones, rerun is
  `policy: PASS (6 checks, 0 findings)`.
- `npm run check:fast` → PASS 11/11 (prettier, eslint, typecheck, policy,
  staged-ts-size, tenant-scope, guardrails, skills, governance, links, deps).
- `npm run build` → PASS (`tsc -b tsconfig.build.json`).
- `npm run plan:status -- --check` → PASS (`docs/plan-status.md` is current).
- `npx vitest run packages/browser-driver/test/scrim-driver.test.ts packages/browser-driver/test/browser-driver-factory.test.ts`
  → 2 files, 12 tests passed.
- `npx vitest run packages/browser-driver/test/scrim-driver.e2e.test.ts` with
  `DO_SIFT_SCRIM_PATH="$PWD/.spikes/scrim-pr/scrim/target/debug/scrim"` → 2
  tests passed.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 DO_SIFT_SCRIM_PATH=/tmp/scrim-pr18/scrim npx vitest run packages/browser-driver`
  → 4 files, 17 tests passed. The two scrim e2e tests ran against the real
  binary; the existing Playwright own-app e2e was skipped explicitly because
  Chromium is not installed in this VM, and the two Playwright guard tests
  passed.
- `npx vitest run packages/browser-driver` without the skip flag failed only
  at the existing Playwright own-app e2e (`Executable doesn't exist ...`
  `chrome-headless-shell`); all scrim tests passed in that run.

Risks/open questions: the synthetic-typing and profile-session limits remain
open and are documented in code and `docs/guardrails.md`; an old scrim binary
ignores the forced env switch; direct driver use still bypasses harness policy
(R-10); real-binary coverage is Linux x86_64 only; Playwright's Chromium e2e
was not run in this VM.

Status: done.

## Risks and open questions

- **Typing is not native input:** synthetic events may fail sites that require
  trusted keyboard input. Do not claim parity with Playwright typing.
- **Profiles are not browser profiles:** a scrim session directory cannot reuse
  an existing Chromium login and has no interactive login screen. Profile mode
  also starts one process per action; latency is unmeasured.
- **An old scrim binary ignores the switch:** the driver always sets
  `SCRIM_NO_CONSENT_RETRY=1`, but v0.3.1 does not read it. The driver cannot
  detect this by version string alone. Docs and tests must name and use a
  `d-oit/scrim` build with PR #18.
- **Platform coverage:** the spike ran only on Linux x86_64. This slice does
  not test Windows or macOS scrim binaries.
- **Policy boundary:** R-10 stays open. Direct driver use bypasses harness site
  policy, so keep the driver host-internal and harness-only. Do not add an app
  or plugin wiring path in this slice.
- **Owner instruction:** SCRIM-02 proceeds with both documented limits and a
  `d-oit/scrim` build containing PR #18 as the supported binary (2027-01-01).
