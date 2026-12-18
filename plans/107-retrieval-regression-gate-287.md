# Plan 107 — Per-query retrieval regressions and baseline identity (#287)

Status: done (2026-12-16; RGR-01, issue #287). Owner: agent.

## Context

`scripts/eval.ts` reduced each retrieval path to mean recall, MRR, and hit
rate, so one query losing a hit while another gained one could pass. The v2
baseline declared `datasetVersion` but comparison checked only schema and
metric blocks; changed labels, corpus text, questions, k, or an embedding model
could silently pass with the same schema version. Per-query behavior,
paraphrase grouping, and a reviewed migration path were missing.

## Tasks

| ID     | Task                                                                                                                        | Status |
| ------ | --------------------------------------------------------------------------------------------------------------------------- | ------ |
| RGR-01 | Per-query BM25/hybrid regression gate, dataset/evaluator identity, paraphrase groups, baseline v3 migration, evidence/tests | done   |

## Implementation notes

- Dataset schema 2 adds stable query IDs, explicit `required` flags, and
  `paraphraseOf` grouping. Canonical SHA-256 content digest covers corpus text,
  questions, judgments, k, required/group policy, and ignores record order.
  Schema version, dataset revision, and content digest stay separate fields.
- Per-path evaluator digests include ranking config; hybrid also includes the
  embedding model identity (`bge-small-en-v1.5`) and `RRF_K`. A model change
  invalidates only the hybrid comparison; dataset changes invalidate both.
  Mismatches stop the gate with a reason and the reviewed migration path.
- Both paths retain per-query `hit`, `recallAtK`, `reciprocalRank`, and
  `rankedEvidenceIds`. Comparison reports losses, improvements, unchanged
  failures, missing pairs, duplicate IDs, empty results, and required-query
  failures. Existing aggregate floors remain enforced.
- Required query losing its hit OR dropping recall@k/reciprocal rank fails
  even when aggregate means recover; non-required losses are still reported and
  counted by aggregate floors. Paraphrase variants stay grouped under their
  source query; `grouped.primary` and `grouped.paraphrases` report separately.
- Baseline v3 (`schemaVersion` 2) stores dataset schema/revision/digest,
  evaluator digests, aggregate metrics, and per-query records for both paths.
  Legacy v2 (`schemaVersion` 1) fails closed with a migration message. The
  separate `npm run eval:retrieval-baseline` command prints a candidate JSON to
  stdout only; CI verification only reads the reviewed baseline.
- `npm run eval:offline` emits a `retrieval-evidence: <json>` line for quality
  tooling. Docs also record an optional paired-revision evaluation pilot using
  these fixtures with no required harness installation.

## Evidence

Files changed: `scripts/retrieval/{dataset,compare,baseline,run}.ts`,
`scripts/retrieval-baseline.ts`, `scripts/eval.ts`,
`evals/datasets/retrieval.json`, `evals/baselines/retrieval-baseline.json`,
`scripts/test/retrieval-eval.test.ts`, `packages/storage/src/embeddings.ts`,
`packages/storage/src/index.ts`, `scripts/tenant-scope-manifest.ts`, `package.json`, `eslint.config.mjs`, `docs/quality-gate.md`,
`.agents/skills/evaluate-retrieval/SKILL.md`, `plans/README.md`,
`plans/107-retrieval-regression-gate-287.md`, `docs/plan-status.md`.

- `npx tsx scripts/retrieval-baseline.ts > /tmp/retrieval-baseline-candidate.json`
  → exit 0. Candidate metrics exactly reproduce baseline v2:
  bm25 `{0.75, 0.8035714285714286, 0.8571428571428571}` and hybrid
  `{0.8214285714285714, 0.8333333333333333, 0.9285714285714286}`; dataset
  revision 2, digest `edf0243ee1941e7c656eaacf95602ebafdc2c99d1bbcc2c327bf7346a0a4fdd6`;
  14 per-query records per path; candidate written to
  `evals/baselines/retrieval-baseline.json` as the reviewed change. Baseline v2
  remains in git history at `06c8468` and earlier commits.
- `npx vitest run scripts/test/retrieval-eval.test.ts` → 12/12 passed
  (validation, reorder-invariant digest, label/text/question/k/model
  invalidation, legacy/malformed baseline refusal, exchanged-hit A/B required
  failure for bm25 and hybrid, rank-regression policy, paraphrase grouping,
  missing/duplicate/empty failures, legacy runner stop, baseline no-write,
  committed fixture identity + v2 aggregate reproduction).
- `npm run eval:offline` → PASS (46 deterministic cases, 0 external network
  calls, 0 paid model calls); committed baseline unchanged by the run.
- `npm run eval:offline` baseline no-write check (SHA-256 before/after) →
  baseline unchanged; `retrieval-evidence:` JSON emitted.
- `npm run tenant-scope` → PASS (218 exports, 37 HTTP routes, 3 MCP tools,
  14 CLI commands) after classifying the new pure `storage.RRF_K` constant.
- `npm run check` → 14/14 PASS (prettier, eslint, typecheck, policy,
  staged-ts-size, tenant-scope, guardrails, skills, governance, links, deps,
  tests, evals, build).
- `npm run plan:status -- --check` → PASS.
- `npm run signals -- verify --set feedback` → verdict green.
- Codacy follow-up (2026-12-16): hoisted local helper arrows to module scope,
  removed dynamic object indexing, added documented lint scope for the fixed
  retrieval dataset/baseline file reads, and used catch-based async cleanup;
  focused tests, eslint, and `npm run check` re-ran 14/14 PASS.
- No live search, LLM call, baseline auto-write, workflow/policy/invariants
  edit, or dependency on #221.

## Risks / open questions

- Per-query baselines are intentionally strict: an intentional ranking change
  needs a reviewed candidate baseline update using the separate command; this
  is the desired regression-gate behavior.
- ONNX inference determinism is assumed across CI platforms (same as RET-02);
  any platform rank drift surfaces as a required/aggregate failure to review.
- Baseline v2 is preserved in git history rather than as a duplicate file.

## Next suggested task

#287 follow-ups are optional. Remaining open issues: #250 (TS7-01 blocked
upstream), #221 (owner-gated live re-measure).
