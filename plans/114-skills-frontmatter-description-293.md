# Plan 114 — Reject empty skill descriptions that consume the next frontmatter field (#293)

Status: done (2026-12-17; SKV-01, issue #293; PR #294). Owner: agent. Renumbered from plan 107 on 2026-12-18 so it no longer shares a number with `107-retrieval-regression-gate-287.md`; task IDs are unchanged.

## Context

`scripts/skills-check.ts` reads the frontmatter `name` and `description` with
`/^name:\s*(.+)$/mu` and `/^description:\s*(.+)$/mu`. In multiline mode `\s*`
can cross a newline. An empty `description:` therefore captures the next
top-level field (for example a long `compatibility:` value) and passes the
20-character minimum even though the description is null.

The validator now parses top-level scalar fields line by line: a value cannot
cross a newline, matching outer quotes are unwrapped, and the trimmed text must
meet the minimum length. Null, whitespace-only, and nested-only descriptions
fail. Directory/name, referenced `npm run` script, and body-length checks stay.

## Tasks

| ID     | Task                                                                                                                      | Method / gate                   | Status |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------ |
| SKV-01 | Reject empty, null, whitespace-only and nested-only skill descriptions for LF and CRLF; add focused tests and run checks. | `vertical-event-slice`; `tests` | done   |

## Acceptance

- `npm run skills:check` on an otherwise valid fixture with an empty
  description followed by a long field fails.
- Null, whitespace-only and nested-only descriptions fail, with LF and CRLF
  frontmatter.
- The current catalog and a valid description at the 20-character boundary
  pass.
- The directory/name, referenced `npm run` script, and body-length checks keep
  their behavior.

## Evidence

Files changed: `scripts/skills-check.ts`, `scripts/test/skills-check.test.ts`,
`plans/114-skills-frontmatter-description-293.md`, `plans/README.md`,
`docs/plan-status.md`.

- Red: `npx vitest run scripts/test/skills-check.test.ts` → 4 failed | 7 passed
  (LF and CRLF empty-description-with-long-sibling and null/nested-only cases
  passed wrongly under the old regex).
- Green: `npx vitest run scripts/test/skills-check.test.ts` → 11 passed (LF and
  CRLF empty, whitespace-only, null, nested-only, quoted-boundary cases; name,
  script, and body checks).
- `npm run skills:check` → `skills: PASS (13 skills validated)`.
- `npm run check:fast` → PASS 11/11.
- `npm run plan:status` → `plan-status: wrote docs/plan-status.md (106 plans)`;
  `npm run plan:status -- --check` → PASS.
- `DO_SIFT_ALLOW_BROWSER_SKIP=1 npm run verify` → PASS (full check 14/14,
  124 test files / 1232 tests; coverage 16 files / 124 tests, statements 86.24%,
  lines 88.17%). Ran under Node v26.15.0 (official tarball; the VM default is
  v24.22.1).

Risks/open questions: the two real-Chromium tests skip locally under
`DO_SIFT_ALLOW_BROWSER_SKIP=1` because the VM lacks the browser system
libraries; CI runs them. The parser supports only the documented simple
frontmatter subset (top-level `key: value` scalars, optional matching quotes);
multi-line or flow-style YAML values are not supported and fail closed.

### CI follow-up — 2026-12-17

Codacy reported two high ErrorProne warnings on PR #294 for `??` expressions
(`match[2] ?? ""` and `m[1] ?? ""`). The parser now splits each frontmatter line
on the first colon, and the already-narrowed `fm` capture is passed directly,
so both `??` expressions are gone. Behavior is unchanged:
`npx vitest run scripts/test/skills-check.test.ts` → 11 passed;
`npm run check:fast` → PASS 11/11.
Status: done.
