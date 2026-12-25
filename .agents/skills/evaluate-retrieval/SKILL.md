---
name: evaluate-retrieval
description: Run and interpret do-sift's fixed evaluation datasets for retrieval, citations, budgets, and cache safety; compare against baselines without overwriting them. Use when measuring retrieval quality, running eval:offline, or judging whether a ranking/index change is an improvement.
---

# evaluate-retrieval

## Procedure

1. Run `npm run eval:offline`. The runner must execute the full registered
   dataset — an empty or partial dataset is a failure (INV-006), never a pass.
2. Compare against `evals/baselines/`. Baselines are versioned artifacts:
   never overwrite silently. A baseline update is its own reviewed change
   with the old version preserved and the reason recorded.
3. Interpret at minimum: passage recall@k, ranking quality, citation-ID
   integrity, cache false-hit count (must be 0 for the exact-cache suite),
   and token ceilings. Mocks prove contract behavior, not factual answer
   quality — say so in the report.
4. Live/manual evaluation (QUAL gate) is the only source of factual-quality
   claims. Do not extrapolate offline scores into quality claims.
5. Record results in the task evidence: dataset version, baseline version,
   per-metric deltas, and whether the change is promoted or rejected.

## Rules

- A change is promoted only if it beats the baseline on the held-out set
  without regressing critical metrics; otherwise revert.
- Required queries (`required: true` in the dataset) must keep their hit and
  must not drop recall@k or reciprocal rank; a required loss fails even when
  another query recovers the aggregate mean. Any primary query (not a
  paraphrase) that loses a hit or rank also fails individually, even when it is
  not required and every aggregate or primary mean holds. Non-required
  paraphrase losses are reported separately and still count against the
  all-query and paraphrase-only aggregate floors.
- Paraphrase variants use `paraphraseOf` to group under their source query and
  are reported separately (`grouped.primary` vs `grouped.paraphrases`) so they
  cannot inflate the primary sample count. Primary-only aggregate floors
  compare recall@k, MRR, and hit rate over primary queries against the baseline
  primary means, so a paraphrase gain cannot mask a primary loss. Each primary
  query loss also fails individually and appears in `primaryFailures`.
  Paraphrase-only aggregate floors compare recall@k, MRR, and hit rate over
  paraphrase variants against the baseline paraphrase means, so a primary gain
  cannot mask a paraphrase loss. Missing actual paraphrase results fail closed
  when the baseline has variants; both paraphrase fields are null when the
  baseline has none.
- Hits map to corpus IDs by their unique passage ID, so duplicate corpus text
  entries cannot collide. Every per-query measurement and `retrieval-evidence`
  record keeps `unmappedHits` beside `rankedEvidenceIds`; unmapped hits keep
  their rank gap and are counted without changing recall.
- Baseline identity covers dataset schema version, dataset revision, canonical
  content digest (corpus text, questions, judgments, k, required/group
  policy), and per-path evaluator digest (hybrid includes embedding model
  identity and RRF k). Changed labels, corpus text, k, question wording, or a
  model change fail closed with a migration message.
- Never edit `evals/baselines/retrieval-baseline.json` by hand or let CI
  auto-write it. Generate a candidate from a trusted reference revision with
  `npm --silent run eval:retrieval-baseline > /tmp/candidate.json`. The command
  prints a review diff against the current baseline to stderr: identity,
  metadata, metric deltas for all-query, primary-only, and paraphrase-only
  means, and added, removed, or changed per-query records, with `unchanged`
  for sections that match. A group present on only one side prints `(none)`.
  `--silent` keeps npm's script banner out of the candidate JSON. Review the
  diff and per-query records, then commit the replacement as its own reviewed
  change. To apply a saved candidate, run
  `npm --silent run eval:retrieval-baseline:apply -- /tmp/candidate.json`; it
  validates the candidate, re-measures to confirm the saved content matches,
  and shows the diff. It writes the baseline atomically only when you add
  `--apply`, and rejects stale, invalid, or legacy candidates. Legacy v2
  baselines and baseline v3 records without
  `unmappedHits` fail closed until migrated; the prior version stays in git
  history.
- `npm run eval:offline` prints a machine-readable `retrieval-evidence: <json>`
  line. An optional paired-revision evaluation pilot can consume these frozen
  fixtures and evidence with no required harness installation; it stays outside
  CI verification and is not coupled to the live-model measurement in #221.
