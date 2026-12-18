# Plan 102 — Page through all collections and browse archived (#270)

Status: done (2026-12-14; COLL-01, issue #270). Owner: maintainer.

## Context

The console requests `/api/collections?limit=50` once; the endpoint caps at
100 and returns no continuation, so an owner with more collections cannot
reach the oldest ones, and there is no access to the API's `includeArchived`
switch. Item paging inside a collection already exists; the index does not.

## Scope and decisions

- Storage: `CollectionsRepository.page()` reads `limit + 1` rows in the
  existing descending `(created_at, id)` order with a strict continuation
  predicate on the last returned tuple; `nextCursor` is an opaque
  base64url-encoded `(created_at, id)` emitted only when more rows exist.
  Malformed cursors throw. `list` stays for existing callers.
- Server: `GET /api/collections` accepts optional `cursor` and
  `includeArchived`, validates the cursor format (400 on malformed), applies
  tenant+owner scope on every page, and returns `nextCursor` when present.
  Handler types updated; no-cursor clients keep working.
- Console: keyboard-accessible `Load more` button and an `Include archived`
  checkbox with busy, empty, retry, and end states; the cursor resets and
  stale in-flight responses are ignored on filter changes; appended pages
  keep existing cards; archived rows are visibly labelled.
- No kernel changes, no model calls, no background jobs.

## Tasks

| ID      | Task                                                             | Method / gate                                                                  | Status |
| ------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------ |
| COLL-01 | Cursor-paged collection index with archived browsing end to end. | `vertical-event-slice`; `tests`, `evals`, `skills`, `feedback`, `verification` | done   |

## Ordered subtasks

1. Red tests: 121 seeded rows (with tied timestamps and archived rows)
   traversed 50/50/21 in order; exact multiples; malformed cursors; owner and
   tenant separation; insertion ahead of the cursor; boundary deletion;
   route cursor plumbing; console Load more / archived toggle.
2. Implement storage paging, the route, and the console controls.
3. Run focused tests, feedback, full check, and task-scoped upstream
   verification; record evidence.

## Acceptance

- Traversal of 121 active rows at 50 per page yields 50/50/21 distinct ids in
  strict (created_at, id) order; exact multiples end cleanly; malformed
  cursors are rejected.
- Owner and tenant isolation hold on every page; rows inserted ahead of the
  cursor never corrupt pagination; deleting the previous boundary row does
  not skip or duplicate.
- Existing clients without a cursor keep working; the console can open the
  51st collection, toggle archived visibility, and retry a failed page.

## Evidence

### COLL-01 evidence (2026-12-14)

Files: `packages/storage/src/collections.ts`,
`packages/storage/test/collections.test.ts`,
`packages/server/src/server-contracts.ts`, `packages/server/src/workspaces.ts`,
`packages/server/src/workspaces-page.ts`, `apps/server/src/main.ts`,
`packages/server/test/workspaces.test.ts`,
`packages/server/test/workspaces-console.e2e.test.ts`,
`scripts/tenant-scope-manifest.ts`, `docs/plan-status.md` (regenerated),
`plans/102-collections-paging-270.md`.

Commands and results:

- Starting state: `npm run check:fast` was red on `typecheck`
  (`handlers.page is not a function`, three collection-route tests returning
  500), `tenant-scope` (`unclassified exports entry
storage.CollectionsRepository.page`), and `prettier` (this plan file). Fixed
  by wiring `page` into the production and test handlers, classifying the new
  repository method as `tenant-bound` in the manifest, and formatting.
- `npx vitest run packages/storage/test/collections.test.ts` — 16 passed;
  7 new paging tests cover 121 rows with tied timestamps 50/50/21 in strict
  `(created_at, id)` order, exact multiples ([50, 50], no empty tail), archived
  visibility both ways, owner/tenant scope on every page, a row inserted ahead
  of the cursor, boundary-row deletion, and rejected limits (0, 101, 2.5).
- `npx vitest run packages/server/test/workspaces.test.ts` — 17 passed; 4 new
  route tests cover page traversal with `nextCursor` (2/2/1, opaque token),
  the legacy no-cursor response shape, eight malformed cursor shapes → 400,
  `limit` bounds → 400, `includeArchived` on/off with an archived label, and a
  cursor replayed by another owner resolving that owner's own scope only.
- `npx vitest run packages/server/test/workspaces-console.e2e.test.ts` — 1
  passed in real Chromium: the console shows `50 collection(s) shown · more
available`, loads 63 across two pages, keeps the archived row hidden until
  the `Include archived` checkbox is ticked, labels it `archived`, hides it
  again on untick (62), and retries a 500-failed page with the same cursor.
- `npm run check:fast` — 11/11 sensors pass.
- `npm run verify` — exit 0 (check + coverage suite).
- `npm run signals -- verify --set feedback` — green, 11 sensors,
  `.do-harness/evidence.feedback.json`.
- `npm run signals -- verify --set verification` — green, 14 sensors,
  `.do-harness/evidence.verification.json`.
- `npm run plan:status` — regenerated `docs/plan-status.md` with plan 102.
- `do-harness task add … --method vertical-event-slice` — task 22; scoped
  `do-harness verify --record --set verification --task 22` recorded the same
  green set.

Risks/open questions: the cursor is unsigned base64url JSON, the same trust
model as the existing item cursor — a forged value can only reposition the
caller's own scoped query and never cross owner or tenant. `workspaces-page.ts`
is now ~640 lines, past the 500-line advisory; the controls belong to this
slice, so the extraction is left as a follow-up rather than mixed in.
`CollectionsHandlers.list` stays for existing callers but the index route no
longer uses it. Plan 100's status line was still `in-progress` on `main` after
its work merged, so this slice flips it and regenerates the index; plan 101
keeps its own status flip in PR #278, where its file lands.

Status: done.
