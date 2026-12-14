# Plan 100 — Exact-cache invalidation on model/evidence change (#266)

Status: CACHE-01 in-progress. Owner: maintainer.

## Context

The exact-answer cache key hashes a sorted, deduplicated set of document
content hashes (`sourceVersions`) plus fixed revisions. Two failure classes
reported in issue #266:

- Switching model fixtures (fixture-1 → fixture-2) with identical evidence
  returned `cached=true` with the old model's answer: `modelRevision` defaults
  to the static `"m0"`, so model identity never reaches the key.
- Changing `maxPassages` (1 → 2) over passages from one document also hit:
  deduping content hashes loses passage identity, and sorting loses packing
  order, so a different effective evidence pack produces the same key.

## Scope and decisions

- Add an ordered `evidenceFingerprints` list to `CacheKeyInput`
  (`contentHash:passageId` per packed passage, in pack order). The canonical
  digest keeps `sourceVersions` sorted but embeds fingerprints in order, so
  pack composition and order both invalidate. `outputCap` (the synthesis
  output reserve) joins the key: it changes packing and the answer envelope.
- Derive the default `modelRevision` from the composed model path
  (`name/modelId`) instead of a static `"m0"`; explicit overrides still win.
- Bump the key prefix `ans:v1:` → `ans:v2:` so legacy entries miss safely
  (same mechanism as every revision bump; no data migration).
- On a hit, confirm every stored citation still resolves in tenant/owner
  scope with one bulk `existingIds` query; unresolved citations degrade the
  hit to evidence-only with no model call and no presented usage (token
  discipline: validation, never a repair loop).
- No schema migration: cache keys live in an indexed text column and legacy
  keys simply never match a v2 lookup.

## Sources

- Issue #266 (repro at 7f570b8): fixture-1 → fixture-2 and maxPassages 1 → 2
  both returned `cached=true` with zero calls to the new input.
- `packages/contracts/src/cache.ts` D5 conservatism notes and the p4/pr4
  revision history in `packages/server/src/answer.ts`.

## Tasks

| ID       | Task                                                                                        | Method / gate                                                                  | Status      |
| -------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------- |
| CACHE-01 | Invalidate the exact cache on model/evidence/output-cap change; confirm citations on a hit. | `vertical-event-slice`; `tests`, `evals`, `skills`, `feedback`, `verification` | in-progress |

## Ordered subtasks

1. Add red regression tests: model swap misses, maxPassages growth misses,
   order/URL changes never return mismatched receipts, identical inputs still
   hit, and the hit-path citation confirmation.
2. Extend `CacheKeyInput` (ordered fingerprints, output cap, v2 prefix) and
   the answer service key inputs; derive the model revision from the model.
3. Add cache-dataset eval cases for ordered fingerprints.
4. Run focused tests, feedback, full check, and task-scoped upstream
   verification; record evidence.

## Acceptance

- Switching model fixtures with identical evidence misses once, then repeats
  with zero calls; increasing maxPassages over a single document likewise.
- Reordered or URL-changed evidence with identical document hashes never
  returns the other input's receipt; identical effective inputs still hit.
- A hit whose stored citations no longer resolve returns evidence-only output
  with zero model calls and no usage.
- Cache-contract evals and answer suites (tenant separation, failed synthesis,
  prompt revisions) stay green.

## Evidence

### CACHE-01 evidence

Files: `packages/contracts/src/cache.ts`, `packages/server/src/answer.ts`,
`packages/server/test/answer.core.test.ts`, `packages/kernel/test/kernel.test.ts`,
`evals/datasets/cache.json`, `docs/architecture/README.md`, `CHANGELOG.md`,
`plans/100-exact-cache-key-266.md`, and `plans/README.md`.

Commands and results:

- Red regression run: `npx vitest run packages/server/test/answer.core.test.ts`
  — the four new #266 tests failed against the v1 key (model swap, pack
  growth, same-hash mirror document, degraded hit all served stale receipts).
- Post-implementation: the same file — 24 passed; `packages/kernel`,
  `packages/server`, `packages/storage`, `tests/security` — 369 passed.
- `npm run eval:offline` — PASS, 47 deterministic cases (5 new cache-key cases
  for ordered fingerprints, passage identity, model revision, output cap).
- `npm run check:fast` — green after a prettier fix-forward and a typecheck
  fix (buildCacheKey now parses `CacheKeyParams` so defaults apply; recorded
  as a straightforward type-surface fix, no sensor strikes).
- `npm run check` — all 14 steps passed.
- `npm run signals -- verify --set feedback` — green; receipt refreshed.
- `do-harness verify --record --set verification --task 19 --jobs 1` — all
  sensors passed; `npm run signals -- verify --set verification` — green on
  the final tree. Upstream task 19 advanced and closed.

Risks/open questions: fingerprints pair content hash with stored passage id,
so a full re-crawl that re-extracts passages invalidates the cache for the
new pack — conservative by design (D5). `buildCacheKey` now runs zod parse per
call; the eval suite showed no measurable regression. Legacy `ans:v1:` rows
are never matched and can be removed by existing retention.

Status: done.
