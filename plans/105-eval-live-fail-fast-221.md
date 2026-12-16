# Plan 105 — eval:live fail-fast on provider errors (#221)

Status: done (2026-12-16; ELF-01, issue #221). Owner: agent.

## Context

Issue #221's 2026-11-29 live run attempt used an invalid OpenRouter key.
The runner caught every model-call exception in the same catch block as
citation validation, scored the failed calls as unresolved citations, kept
looping through the corpus, and wrote an output artifact with misleading
scores. The failed-run artifact was deleted by hand.

The runner now treats an authentication or provider error as a hard stop: stop
at the first failed call and write no output file, including when earlier cases
succeeded. A citation failure after a completed call is still a scoring
outcome and keeps the existing gate behavior.

Out of scope: the paid live re-measure (still owner-gated on a valid key),
`--output` path sanitization for model IDs containing `/`, cost-estimate
rates, and CLI key-loading changes.

## Tasks

| ID     | Task                                                                                                             | Status |
| ------ | ---------------------------------------------------------------------------------------------------------------- | ------ |
| ELF-01 | Stop `eval:live` at the first authentication or provider error; write no artifact when calls fail; offline tests | done   |

## Acceptance

- The first authentication error, HTTP error, rate limit, timeout, or
  transport failure stops the run immediately: no further model calls.
- No output file is written when any call fails, including after a successful
  earlier case.
- Completed calls with unresolved citations still score and write the artifact.
- Tests stub `fetch`; zero network calls, zero spend, no repo artifact.

## Evidence

### ELF-01 evidence — 2026-12-16

Files: `scripts/eval-live.ts`, `scripts/test/eval-live-fail-fast.test.ts`,
`docs/live-eval-runbook.md`, `plans/README.md`, `plans/105-eval-live-fail-fast-221.md`,
`docs/plan-status.md`.

Commands:

- Red: `npx vitest run scripts/test/eval-live-fail-fast.test.ts` → FAIL (old
  runner made 8 calls on 401/429/500/transport and wrote an artifact instead of
  stopping after the first call).
- Green: `npx vitest run scripts/test/eval-live-fail-fast.test.ts scripts/test/eval-live-observations.test.ts` → PASS (7 tests: 6 new fail-fast tests + existing observation test).
- `npm run check:fast` → PASS 11/11.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run verify` → PASS (full check 14/14,
  123 test files / 1217 tests, then 16 unit files / 124 tests). The two
  real-Chromium tests were skipped locally because this VM lacks the system
  libraries (`libglib-2.0.so.0`); CI installs Chromium with `--with-deps`, so CI
  runs them. A plain `npm run verify` failed only on those two browser launch
  tests before the local skip flag.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set feedback` →
  green (11 sensors).
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run signals -- verify --set verification` →
  green (13 sensors: includes tests, evals, and build).
- `npm run plan:status` → wrote `docs/plan-status.md` (104 plans);
  `npm run plan:status -- --check` → PASS.
- CI fix: hoisted the unrun-artifact builder to module-scope `buildUnrunArtifact`
  (Codacy Biome `useQwikValidLexicalScope` false positive on a `const` arrow);
  `npx vitest run scripts/test/eval-live-fail-fast.test.ts scripts/test/eval-live-observations.test.ts`
  → PASS (7 tests); `npm run check:fast` → PASS 11/11.

Risks/open questions: none for the fail-fast change. Provider errors now
return an in-memory failure with empty scores and no file; the CLI prints the
reason and exits 1. Activation errors still reject and are caught by the CLI
with a clean message and no file. The paid live run remains blocked on a valid
owner-provided key.

Status: done.
