# Plan 101 — Offline research run diff by URL and content hash (#271)

Status: done (2026-12-15; RDIFF-01, PR #278). Owner: maintainer.

## Context

After repeating a question, a researcher needs to know which sources appeared,
disappeared, or changed content between two stored search runs. `research
show` selects `content_hash` but omits it from the exported document mapping,
and comparing two runs manually is the only option today.

## Scope and decisions

- Pure helper `diffResearchRuns` in `packages/server/src/research-diff.ts`:
  per canonical URL, compare the sets of distinct stored content hashes.
  Groups: `added` (only in the second run), `absent-from-second-run` (only in
  the first — never called "deleted"), `changed` (both, distinct single hash
  sets), `unchanged` (both, identical hash sets), `unknown` (present in both
  but a hash is missing or a URL carries multiple distinct versions — no
  guessing). Deterministic URL-sorted ordering, schema version 1.
- `research diff --owner <id> --from <request-id> --to <request-id>
[--format table|json] [--out <new-file.json>] [--tenant <id>]`: both runs
  resolved under the same owner+tenant with `mode='search'`; unknown,
  inaccessible, and non-search ids are rejected with the same message shape
  as `research show`. `--out` uses exclusive creation (no overwrite). No
  network, no model calls, no storage mutation.
- Run status and retrieval times are reported separately from the groups;
  incomplete/failed runs are flagged so an empty group cannot imply a source
  was deleted. Questions are never emitted by this command.
- `research show` now also exposes `content_hash`/`contentHash` per document.
- Documented in CLI USAGE with an offline example; deterministic JSON key
  order is fixed by construction and arrays are URL-sorted.

## Tasks

| ID       | Task                                                               | Method / gate                                                                  | Status |
| -------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ------ |
| RDIFF-01 | Offline run diff grouping by canonical URL and distinct hash sets. | `vertical-event-slice`; `tests`, `evals`, `skills`, `feedback`, `verification` | done   |

## Ordered subtasks

1. Red tests: pure-helper grouping matrix (changed/unchanged/unique/adds,
   reversed direction, identical runs, shuffled input order, duplicates,
   missing hashes, empty and failed runs) and CLI behaviors (rejections, no
   overwrite, redaction, stable JSON).
2. Implement the helper and the `research diff` command; expose content hash
   in `research show`.
3. Document the command; run focused tests, feedback, full check, and
   task-scoped upstream verification; record evidence.

## Acceptance

- Fixture A with one changed, one unchanged, and one unique URL; fixture B
  adds a URL: group counts correct in both directions; identical runs report
  all unchanged; JSON is stable under shuffled insertion order.
- Duplicate URLs, missing hashes, empty and failed runs never guess: they
  land in `unknown` or are flagged as incomplete runs.
- Unknown, inaccessible, and non-search ids are rejected consistently; no
  file overwrite; zero network/model calls.

## Evidence

### RDIFF-01 evidence

Files: `packages/server/src/research-diff.ts`, `packages/server/src/index.ts`,
`packages/server/test/research-diff.test.ts`, `apps/cli/src/cli.ts`,
`apps/cli/test/cli.test.ts`, `docs/deployment.md`, `CHANGELOG.md`,
`plans/101-research-diff-271.md`, `plans/README.md`,
`docs/plan-status.md` (regenerated).

Commands and results:

- Red tests were written with the implementation in the same slice; the
  pure-helper suite covers the full grouping matrix (8 tests), and the CLI
  suite covers counts, reversed direction, identical runs, failed-run
  warning, stable JSON under shuffled insertion order, exclusive `--out`,
  and unknown/non-search/option rejections (51 tests in the file, all pass).
- `npx vitest run packages/server/test/research-diff.test.ts` — 8 passed.
- `npx vitest run apps/cli/test/cli.test.ts` — 51 passed.
- `npm run check:fast` and `npm run check` — green (14/14 steps).
- `npm run signals -- verify --set feedback` and `--set verification` — green.
- `do-harness verify --record --set verification --task 20` — recorded below.

Risks/open questions: URL matching is exact canonical-URL string equality;
aliases that canonicalize differently are intentionally treated as distinct
sources rather than guessed. `diffResearchRuns` is O(urls × documents) per
run — fine for CLI-sized corpora, revisit if a server route ever needs it.

Status: done.
