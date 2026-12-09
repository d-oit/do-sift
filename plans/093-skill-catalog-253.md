# Plan 093 — Skill catalog improvements (issue #253)

Status: done (2026-12-09; SKCAT-01 and SKCAT-02 complete). Owner: maintainer.

## Context

Issue #253 asks for large-file splitting guidance, a fuller dependency-triage
procedure, skill validation, and contributor discovery. The repository already
has the latter two mechanisms:

- `scripts/skills-check.ts` validates skill frontmatter, directory/name
  agreement, descriptions, procedure length, and referenced `npm run` scripts.
  It is registered in `scripts/check.ts`, the first-party and upstream signal
  registries, and enforces `INV-002`; the invariant probe in
  `scripts/test/invariant-enforcement.test.ts` checks both a valid fixture and
  a mismatched skill name.
- `CONTRIBUTING.md` already has a Skills section linking `.agents/SKILLS.md`
  and explaining the skills sensor.

The remaining gaps are guidance in `implement-slice` for safely splitting an
oversized file touched by a task, and a decision procedure in
`dependency-freshness` for audit triage and npm install/update commands.

## Scope and decisions

- Extend the existing `implement-slice` skill rather than add a
  `split-large-file` skill. The skills coverage matrix says to extend an
  existing procedure unless it cannot own the work without a second source of
  truth.
- Treat `do-harness loc`'s 500-line report as advisory. Guidance applies when
  the task touches an oversized file; it must not create a repository-wide
  limit or require unrelated refactors.
- Extend `dependency-freshness` only. Keep its existing severity/exploitability
  framing, major-upgrade planning rule, and exception expiry limit of 90 days.
- Do not add a per-skill sandbox/test framework or duplicate the existing
  validator and contributor instructions. Preserve their current coverage.
- No changes to workflows, `plans/invariants.json`, policy enforcement, or
  dependency versions.

## Tasks

| ID       | Task                                                                                                                                                                                  | Method / gate                                         | Status |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------ |
| SKCAT-01 | Extend `implement-slice` with conditional, safe module-splitting guidance for an oversized file a task must change; update its catalog entry deliberately if its description changes. | `vertical-event-slice`; `skills`, `links`, `feedback` | done   |
| SKCAT-02 | Extend `dependency-freshness` with an audit decision flow, npm command-selection guidance, and an owned/expiring exception example.                                                   | `vertical-event-slice`; `skills`, `links`, `feedback` | done   |

## Ordered subtasks

1. **SKCAT-01:** Use `do-harness loc` as a signal, not a gate. Explain when to
   split versus leave an unrelated over-budget file alone; show how to choose
   a module boundary, preserve exports/callers, move or add focused tests, and
   record the split in the task plan. Avoid broad refactors and compatibility
   shims.
2. **SKCAT-02:** Give an ordered audit-triage path that checks reachability and
   severity before choosing patch/minor, major-plan, override, wait/pin, or a
   time-limited exception. Distinguish `npm install`, `npm update`, and
   `npm ci` by their role in changing manifests/lockfiles versus reproducing
   the committed lockfile. Include a compact risk-record example with owner,
   rationale, and expiry no later than 90 days.
3. After each documentation slice, run the skills and links checks plus the
   feedback set. Before handoff, run the verification set and record exact
   commands/results in this plan. No new tests are planned unless implementation
   changes executable validation behavior.

## Acceptance

- `implement-slice` gives an actionable split procedure for files reported by
  `do-harness loc`, while keeping the 500-line figure advisory and limiting
  advice to files relevant to the active task.
- `dependency-freshness` has a usable audit decision flow, accurate npm
  command-selection guidance, and an example exception with an owner and
  bounded expiry; existing gates are not weakened.
- The `.agents/SKILLS.md` index remains accurate if skill metadata or scope
  summaries change. `CONTRIBUTING.md` continues to point contributors to that
  index and the existing skills sensor; do not add a duplicate section.
- Existing `INV-002` validation remains active and green. No new skill,
  validator, sandbox harness, network dependency, or package dependency is
  introduced.
- Record per-task evidence and final first-party feedback/verification results.
  Register upstream tasks only after these plan rows exist, and record their
  returned numeric IDs in the evidence.

## Baseline inspection

On 2026-12-09, read `scripts/skills-check.ts`, `scripts/check.ts`,
`scripts/dev-harness/sensors.ts`, `do-harness.toml`,
`scripts/test/invariant-enforcement.test.ts`, `plans/invariants.json`,
`CONTRIBUTING.md`, `.agents/SKILLS.md`, and the two skill procedures. The
validator and contributor-discovery items in issue #253 are already present;
the two task rows above cover the remaining guidance gaps.

## Evidence

### SKCAT-01 evidence — 2026-12-09

Upstream task: 11 (`vertical-event-slice`; do-harness 0.10.0).

Files: `.agents/skills/implement-slice/SKILL.md`, `.agents/SKILLS.md`,
`plans/093-skill-catalog-253.md`, and `plans/README.md`.

Commands:

- `do-harness task add "SKCAT-01 large-file guidance in implement-slice" --method vertical-event-slice` -> task 11. The task persisted after upgrading the CLI to v0.10.0.
- `do-harness verify --record --only tests --task 11 --output /tmp/do-sift-skcat-01-tests.json` -> PASS; the same command with `--output /tmp/do-sift-skcat-01-implement-tests.json` -> PASS.
- `do-harness verify --record --only evals --task 11 --output /tmp/do-sift-skcat-01-evals.json` -> PASS; `do-harness verify --record --only skills --task 11 --output /tmp/do-sift-skcat-01-skills.json` -> PASS; `do-harness task advance 11` (five transitions) -> PASS.
- `npm run signals -- verify --set feedback` -> one initial run failed formatting in `.agents/SKILLS.md` and this plan; after `npx prettier --write .agents/SKILLS.md plans/093-skill-catalog-253.md`, rerun PASS (11/11).
- `npm run signals -- verify --set verification` -> PASS (14/14).
- `do-harness verify --record --set verification --task 11 --output /tmp/do-sift-skcat-01-verification.json` -> PASS (14/14); `do-harness status --set verification --evidence /tmp/do-sift-skcat-01-verification.json` -> green/current; `do-harness task done 11` -> PASS.
- `do-harness version` -> 0.10.0. Its Linux release archive passed `sha256sum --check` against `checksums.txt` and `gh attestation verify --repo d-o-hub/do-harness`.

Risks/open questions: The initial feedback attempt also returned an invalid
event-body `durationMs` (< 0) error after the format failure. It did not recur
on the successful feedback or verification runs; no harness code was changed.
No remaining SKCAT-01-specific risks.
Status: done.

### SKCAT-02 evidence — 2026-12-09

Upstream task: 12 (`vertical-event-slice`; do-harness 0.10.0).

Files: `.agents/skills/dependency-freshness/SKILL.md`,
`plans/093-skill-catalog-253.md`, and `plans/README.md`.

Commands:

- `do-harness task add "SKCAT-02 dependency-triage flow in dependency-freshness" --method vertical-event-slice` -> task 12.
- `do-harness verify --record --only tests --task 12 --output /tmp/do-sift-skcat-02-tests.json` -> PASS; the same command with `--output /tmp/do-sift-skcat-02-implement-tests.json` -> PASS.
- `do-harness verify --record --only evals --task 12 --output /tmp/do-sift-skcat-02-evals.json` -> PASS; `do-harness verify --record --only skills --task 12 --output /tmp/do-sift-skcat-02-skills.json` -> PASS; `do-harness task advance 12` (five transitions) -> PASS.
- `npm run signals -- verify --set feedback` -> first attempt failed `format` on this plan; after `npx prettier --write plans/093-skill-catalog-253.md`, rerun PASS (11/11).
- `npm run signals -- verify --set verification` -> PASS (14/14).
- `do-harness verify --record --set verification --task 12 --output /tmp/do-sift-skcat-02-verification.json` -> PASS (14/14); `do-harness status --set verification --evidence /tmp/do-sift-skcat-02-verification.json` -> green/current; `do-harness task done 12` -> PASS.

Risks/open questions: The exception example is dated to the current
`DEP-TAR-2026-12` record (expires 2027-03-04); the skill explicitly requires
rechecking live audit and mitigation facts rather than copying the waiver.
No dependency state or package files changed.
Status: done.
