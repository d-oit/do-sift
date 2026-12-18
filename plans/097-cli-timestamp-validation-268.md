# Plan 097 — CLI timestamp validation and instant comparisons (#268)

Status: done (2026-12-13; CLI-01). Owner: maintainer.

## Context

`research list` validates date strings with `Date` but sends their original
text to SQL, so equivalent timestamps with different offsets can compare
incorrectly. `Date` also accepts some impossible calendar dates by rolling
them forward. Retention cutoffs use `Date.parse` and can therefore accept the
same invalid dates before a confirmed mutation.

## Scope and decisions

- Use one strict parser for research-list bounds and both retention cutoffs.
  Validate Gregorian calendar and time components, validate numeric offsets,
  then normalize to UTC.
- Date-only bounds are UTC and inclusive: `since`/cutoff start at midnight;
  `until` ends at `23:59:59.999Z`. Date-times must carry `Z` or a numeric
  `±HH:MM` offset; reject unqualified local date-times to avoid host-timezone
  dependent results. Support at most millisecond fractional precision.
- Compare research bounds as instants before querying. Keep indexed SQL text
  comparisons and explicitly include/exclude legacy whole-second strings at
  millisecond boundaries where their lexical order differs from their instant.
- Validate invalid retention cutoffs before any query or mutation. Preserve the
  current-UTC-day accounting guard, dry-run receipts, and member-change
  retention floor. No schema migration or mutation outside disposable tests.

## Sources

- [RFC 3339, section 4.4](https://www.rfc-editor.org/rfc/rfc3339): unqualified
  local timestamps are ambiguous and harm interoperability; this task rejects
  timezone-less date-times.
- [MDN `Date.parse()`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Date/parse):
  date-only strings imply UTC while date-times without a zone use local time;
  nonstandard parsing can vary by implementation. The shared parser avoids
  those implicit and lenient behaviors.
- [MDN `Date`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Date):
  JavaScript `Date` represents integral milliseconds since the epoch and ignores
  leap seconds, so the accepted CLI precision is milliseconds and second 60 is
  rejected rather than silently coerced.

## Tasks

| ID     | Task                                                                                                       | Method / gate                                                                  | Status |
| ------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------ |
| CLI-01 | Strictly validate and normalize CLI timestamps; compare ranges by instant and protect retention mutations. | `vertical-event-slice`; `tests`, `evals`, `skills`, `feedback`, `verification` | done   |

## Ordered subtasks

1. Add failing parser, range, boundary-precision, and invalid-confirmed-cutoff
   tests using in-memory/disposable fixtures.
2. Implement the shared strict parser and normalize research-list and retention
   bounds; reject reversed ranges before executing SQL.
3. Preserve indexable time comparisons and legacy second-precision equality;
   retain date-only semantics, daily accounting protection, and the member
   history floor.
4. Document accepted timestamp forms and the explicit-zone requirement; run
   focused tests, feedback, and verification, then record evidence.

## Acceptance

- Offset-equivalent `--since`/`--until` bounds return the same inclusive rows
  as UTC bounds, including rows stored with `Z` and `.000Z`; midnight and the
  last millisecond of a UTC date remain inclusive.
- Accept leap day 2028-02-29; reject impossible dates, month 13, malformed or
  out-of-range time-zone offsets, unsupported fractions, and reversed ranges
  with CLI usage exit code 2 before any research query.
- Both `retention prune` and `retention prune-changes` reject invalid
  `--cutoff` values with `--confirm` before querying or mutating rows. Existing
  valid dry-run receipts, current-day accounting protection, and the 30-day
  member-change floor remain intact.
- `docs/deployment.md` and CLI usage explain date-only UTC semantics and that
  date-times require an explicit zone.

## Evidence

### CLI-01 evidence

Files changed:

- `CHANGELOG.md`
- `apps/cli/src/cli.ts`
- `apps/cli/test/cli.test.ts`
- `docs/deployment.md`
- `packages/storage/src/index.ts`
- `packages/storage/src/retention.ts`
- `packages/storage/src/timestamps.ts`
- `packages/storage/test/retention.test.ts`
- `plans/097-cli-timestamp-validation-268.md`
- `plans/README.md`
- `scripts/tenant-scope-manifest.ts`

Commands:

- `npx vitest run apps/cli/test/cli.test.ts packages/storage/test/retention.test.ts` — 5 expected regression failures before implementation; 64 passed after.
- `npm run signals -- verify --set feedback` — final run green, all 11 sensors passed.
- `do-harness verify --record --set feedback --task 16` — all 11 sensors passed.
- `do-harness verify --record --set verification --task 16` — all 14 sensors passed, including tests, evals, and build.

Skills/workflow: `htn-planner`, `implement-slice`, `dev-signals`; do-harness task 16. The upstream CLI printed a non-failing binary revision warning.
Risks/open questions: no unresolved issues. Date-times require an explicit zone and seconds; fractional precision is limited to milliseconds and leap seconds are rejected.
Status: done.
