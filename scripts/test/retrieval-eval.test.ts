import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EMBEDDING_MODEL_ID, RRF_K } from "@do-sift/storage";
import { describe, expect, it } from "vitest";
import {
  buildCandidateBaseline,
  formatBaselineCandidateDiff,
  identityMismatches,
  reconfirmMismatches,
  validateBaseline,
  type RetrievalBaseline,
} from "../retrieval/baseline.js";
import {
  aggregateMetrics,
  evaluatePath,
  measureQueries,
  summarizeGroups,
  type QueryMeasurement,
} from "../retrieval/compare.js";
import {
  bm25EvaluatorIdentity,
  datasetContentDigest,
  datasetIdentity,
  evaluatorDigest,
  hybridEvaluatorIdentity,
  validateRetrievalDataset,
  type RetrievalDataset,
  type RetrievalQuery,
} from "../retrieval/dataset.js";
import {
  parseRetrievalBaselineApplyArgs,
  runRetrievalBaselineApply,
} from "../retrieval-baseline-apply.js";
import { runRetrievalBaselineCandidate } from "../retrieval-baseline.js";
import { runRetrievalEvaluation } from "../retrieval/run.js";

const ROOT = process.cwd();

function makeQuery(
  overrides: Partial<RetrievalQuery> & Pick<RetrievalQuery, "id" | "name" | "question">,
): RetrievalQuery {
  const query: RetrievalQuery = {
    id: overrides.id,
    name: overrides.name,
    question: overrides.question,
    relevant: overrides.relevant ?? ["p1"],
    k: overrides.k ?? 2,
    required: overrides.required ?? false,
  };
  if (overrides.paraphraseOf !== undefined) query.paraphraseOf = overrides.paraphraseOf;
  return query;
}

function makeDataset(overrides: Partial<RetrievalDataset> = {}): RetrievalDataset {
  return {
    schemaVersion: 2,
    revision: 2,
    description: "synthetic retrieval fixture",
    corpus: [
      { id: "p1", text: "alpha retrieval text" },
      { id: "p2", text: "beta retrieval text" },
      { id: "p3", text: "gamma retrieval text" },
    ],
    queries: [
      makeQuery({
        id: "q-a",
        name: "query A",
        question: "what is alpha?",
        relevant: ["p1"],
        required: true,
      }),
      makeQuery({
        id: "q-b",
        name: "query B",
        question: "what is beta?",
        relevant: ["p2"],
        required: true,
      }),
      makeQuery({
        id: "q-paraphrase",
        name: "paraphrase of A",
        question: "describe alpha",
        relevant: ["p3"],
        required: false,
        paraphraseOf: "q-a",
      }),
    ],
    ...overrides,
  };
}

function measure(queryId: string, overrides: Partial<QueryMeasurement> = {}): QueryMeasurement {
  const result: QueryMeasurement = {
    queryId,
    k: 2,
    required: true,
    hit: true,
    recallAtK: 1,
    reciprocalRank: 1,
    rankedEvidenceIds: ["p1"],
    unmappedHits: 0,
    ...overrides,
  };
  return result;
}

function makeBaseline(dataset: RetrievalDataset): RetrievalBaseline {
  const bm25 = [measure("q-a"), measure("q-b")];
  const hybrid = [measure("q-a"), measure("q-b")];
  return buildCandidateBaseline({
    dataset,
    bm25,
    hybrid,
    evaluatorDigests: {
      bm25: evaluatorDigest(bm25EvaluatorIdentity()),
      hybrid: evaluatorDigest(hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K)),
    },
    recordedAtUtc: "2026-12-16T00:00:00Z",
  });
}

function buildBaselineWith(
  dataset: RetrievalDataset,
  bm25: QueryMeasurement[],
  hybrid: QueryMeasurement[],
  recordedAtUtc = "2026-12-16T00:00:00Z",
  baselineVersion?: number,
): RetrievalBaseline {
  return buildCandidateBaseline({
    dataset,
    bm25,
    hybrid,
    evaluatorDigests: {
      bm25: evaluatorDigest(bm25EvaluatorIdentity()),
      hybrid: evaluatorDigest(hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K)),
    },
    recordedAtUtc,
    ...(baselineVersion === undefined ? {} : { baselineVersion }),
  });
}

describe("retrieval dataset identity", () => {
  it("validates stable unique IDs, labels, k, and paraphrase groups", () => {
    const dataset = makeDataset();
    expect(validateRetrievalDataset(dataset)).toEqual([]);
    expect(
      validateRetrievalDataset({
        ...dataset,
        corpus: [
          { id: "p1", text: "shared retrieval text" },
          { id: "p2", text: "shared retrieval text" },
          { id: "p3", text: "gamma retrieval text" },
        ],
      }),
    ).toEqual([]);
    expect(validateRetrievalDataset({ ...dataset, schemaVersion: 1 })).toContainEqual(
      expect.stringContaining("schemaVersion must be 2"),
    );
    expect(
      validateRetrievalDataset({
        ...dataset,
        queries: [...dataset.queries, { ...dataset.queries[0] }],
      }),
    ).toContainEqual(expect.stringContaining("duplicate query id"));
    expect(
      validateRetrievalDataset({
        ...dataset,
        corpus: [...dataset.corpus, dataset.corpus[0]],
      }),
    ).toContainEqual(expect.stringContaining("duplicate corpus id"));
    expect(
      validateRetrievalDataset({
        ...dataset,
        queries: [{ ...dataset.queries[0], id: "" }],
      }),
    ).toContainEqual(expect.stringContaining(".id must be a non-empty string"));
    expect(validateRetrievalDataset({ ...dataset, corpus: [], queries: [] })).toEqual(
      expect.arrayContaining([
        expect.stringContaining("corpus must be a non-empty array"),
        expect.stringContaining("queries must be a non-empty array"),
      ]),
    );
    expect(
      validateRetrievalDataset({
        ...dataset,
        queries: [{ ...dataset.queries[0], relevant: ["missing"] }],
      }),
    ).toContainEqual(expect.stringContaining("unknown corpus id missing"));
    expect(
      validateRetrievalDataset({
        ...dataset,
        queries: [{ ...dataset.queries[0], k: 0 }],
      }),
    ).toContainEqual(expect.stringContaining("k must be a positive integer"));
    expect(
      validateRetrievalDataset({
        ...dataset,
        queries: [makeQuery({ id: "q-a", name: "a", question: "a", paraphraseOf: "missing" })],
      }),
    ).toContainEqual(expect.stringContaining("paraphrases unknown query missing"));
  });

  it("fingerprints content, labels, questions, and k while ignoring record order", () => {
    const dataset = makeDataset();
    const reordered: RetrievalDataset = {
      ...dataset,
      corpus: [...dataset.corpus].reverse(),
      queries: [...dataset.queries].reverse().map((query) => ({
        ...query,
        relevant: [...query.relevant].reverse(),
      })),
    };
    expect(datasetContentDigest(reordered)).toBe(datasetContentDigest(dataset));

    const changedLabel: RetrievalDataset = {
      ...dataset,
      queries: dataset.queries.map((query) =>
        query.id === "q-a" ? { ...query, relevant: ["p2"] } : query,
      ),
    };
    const changedText: RetrievalDataset = {
      ...dataset,
      corpus: dataset.corpus.map((entry) =>
        entry.id === "p1" ? { ...entry, text: "changed text" } : entry,
      ),
    };
    const changedQuestion: RetrievalDataset = {
      ...dataset,
      queries: dataset.queries.map((query) =>
        query.id === "q-a" ? { ...query, question: "different wording" } : query,
      ),
    };
    const changedK: RetrievalDataset = {
      ...dataset,
      queries: dataset.queries.map((query) => (query.id === "q-a" ? { ...query, k: 3 } : query)),
    };
    for (const changed of [changedLabel, changedText, changedQuestion, changedK]) {
      expect(datasetContentDigest(changed)).not.toBe(datasetContentDigest(dataset));
    }
    const bumpedRevision = { ...dataset, revision: 3 };
    expect(datasetIdentity(bumpedRevision).contentDigest).toBe(
      datasetIdentity(dataset).contentDigest,
    );
    expect(datasetIdentity(bumpedRevision).revision).toBe(3);
  });

  it("keeps bm25 evaluator identity stable when the hybrid model changes", () => {
    const bm25 = bm25EvaluatorIdentity();
    const hybridA = hybridEvaluatorIdentity("model-a", 60);
    const hybridB = hybridEvaluatorIdentity("model-b", 60);
    expect(evaluatorDigest(bm25)).toBe(evaluatorDigest(bm25EvaluatorIdentity()));
    expect(evaluatorDigest(hybridA)).not.toBe(evaluatorDigest(hybridB));

    const dataset = makeDataset();
    const baseline = makeBaseline(dataset);
    const matchingDigests = {
      bm25: evaluatorDigest(bm25),
      hybrid: evaluatorDigest(hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K)),
    };
    const baselineWithOtherModel = makeBaseline(dataset);
    baselineWithOtherModel.evaluatorDigests = {
      bm25: evaluatorDigest(bm25),
      hybrid: evaluatorDigest(hybridB),
    };
    const mismatches = identityMismatches(dataset, matchingDigests, baselineWithOtherModel);
    expect(mismatches.bm25).toBeNull();
    expect(mismatches.hybrid).toEqual(expect.stringContaining("evaluator digest"));
    expect(identityMismatches(dataset, matchingDigests, baseline)).toEqual({
      bm25: null,
      hybrid: null,
    });

    const changedDataset = { ...dataset, revision: 3 };
    const datasetMismatches = identityMismatches(changedDataset, matchingDigests, baseline);
    expect(datasetMismatches.bm25).toEqual(expect.stringContaining("dataset revision"));
    expect(datasetMismatches.hybrid).toEqual(expect.stringContaining("eval:retrieval-baseline"));
  });
});

describe("retrieval baseline contract", () => {
  it("builds a sorted candidate with per-query evidence and reproduces its metrics", () => {
    const dataset = makeDataset();
    const candidate = buildCandidateBaseline({
      dataset,
      bm25: [measure("q-b"), measure("q-a")],
      hybrid: [measure("q-a"), measure("q-b")],
      evaluatorDigests: {
        bm25: evaluatorDigest(bm25EvaluatorIdentity()),
        hybrid: evaluatorDigest(hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K)),
      },
      recordedAtUtc: "2026-12-16T00:00:00Z",
    });
    expect(candidate.schemaVersion).toBe(2);
    expect(candidate.baselineVersion).toBe(4);
    expect(candidate.queries.bm25.map((entry) => entry.queryId)).toEqual(["q-a", "q-b"]);
    expect(candidate.queries.bm25[0]?.rankedEvidenceIds).toEqual(["p1"]);
    expect(candidate.queries.bm25[0]?.unmappedHits).toBe(0);
    expect(candidate.metrics.bm25).toEqual(aggregateMetrics(candidate.queries.bm25));
    expect(validateBaseline(candidate)).toEqual({ ok: true, baseline: candidate });
  });

  it("rejects legacy baselines and malformed per-query data instead of passing silently", () => {
    const legacy = validateBaseline({
      schemaVersion: 1,
      baselineVersion: 2,
      dataset: "retrieval.json",
      datasetVersion: 1,
      metrics: { bm25: { meanRecallAtK: 1, meanMRR: 1, meanHitRate: 1 } },
    });
    expect(legacy.ok).toBe(false);
    if (!legacy.ok) {
      expect(legacy.kind).toBe("legacy");
      expect(legacy.migrationPath).toContain("eval:retrieval-baseline");
      expect(legacy.migrationPath).toContain("git history");
    }

    const valid = makeBaseline(makeDataset());
    const empty = { ...valid, queries: { bm25: [], hybrid: [] } };
    const emptyResult = validateBaseline(empty);
    expect(emptyResult.ok).toBe(false);

    const duplicate = {
      ...valid,
      queries: {
        bm25: [...valid.queries.bm25, valid.queries.bm25[0]],
        hybrid: valid.queries.hybrid,
      },
    };
    const duplicateResult = validateBaseline(duplicate);
    expect(duplicateResult.ok).toBe(false);
    if (!duplicateResult.ok) {
      expect(duplicateResult.errors.join("; ")).toContain("duplicate query id");
    }

    const badUnmapped = {
      ...valid,
      queries: {
        bm25: valid.queries.bm25.map((entry, index) =>
          index === 0 ? { ...entry, unmappedHits: -1 } : entry,
        ),
        hybrid: valid.queries.hybrid,
      },
    };
    const badUnmappedResult = validateBaseline(badUnmapped);
    expect(badUnmappedResult.ok).toBe(false);
    if (!badUnmappedResult.ok) {
      expect(badUnmappedResult.errors.join("; ")).toContain("unmappedHits");
    }
  });
});

describe("per-query retrieval gate", () => {
  it.each(["bm25", "hybrid"] as const)(
    "reports exchanged hits and fails a required loss on %s despite equal aggregates",
    (path) => {
      const baselineQueries = [
        measure("q-a", { required: true }),
        measure("q-b", {
          required: true,
          hit: false,
          recallAtK: 0,
          reciprocalRank: 0,
          rankedEvidenceIds: [],
        }),
      ];
      const actualQueries = [
        measure("q-a", {
          required: true,
          hit: false,
          recallAtK: 0,
          reciprocalRank: 0,
          rankedEvidenceIds: [],
        }),
        measure("q-b", { required: true }),
      ];
      const floor = aggregateMetrics(baselineQueries);
      expect(aggregateMetrics(actualQueries)).toEqual(floor);
      const evaluation = evaluatePath({
        path,
        baselineQueries,
        actualQueries,
        floor,
        requiredIds: new Set(["q-a", "q-b"]),
      });
      expect(evaluation.path).toBe(path);
      expect(evaluation.transitions.map((t) => [t.queryId, t.kind])).toEqual([
        ["q-a", "lost-hit"],
        ["q-b", "gained-hit"],
      ]);
      expect(evaluation.losses.map((t) => t.queryId)).toEqual(["q-a"]);
      expect(evaluation.improvements.map((t) => t.queryId)).toEqual(["q-b"]);
      expect(evaluation.requiredFailures.map((t) => t.queryId)).toEqual(["q-a"]);
      expect(evaluation.passed).toBe(false);
    },
  );

  it("fails a required rank regression but reports non-required losses separately", () => {
    const baselineQueries = [
      measure("q-a", { required: true }),
      measure("q-b", { required: true }),
      measure("q-paraphrase", { required: false, paraphraseOf: "q-a" }),
    ];
    const actualQueries = [
      measure("q-a", { required: true, reciprocalRank: 0.5, rankedEvidenceIds: ["p2", "p1"] }),
      measure("q-b", { required: true }),
      measure("q-paraphrase", {
        required: false,
        paraphraseOf: "q-a",
        hit: false,
        recallAtK: 0,
        reciprocalRank: 0,
        rankedEvidenceIds: [],
      }),
    ];
    const lowFloor = { meanRecallAtK: 0, meanMRR: 0, meanHitRate: 0 };
    const evaluation = evaluatePath({
      path: "hybrid",
      baselineQueries,
      actualQueries,
      floor: lowFloor,
      requiredIds: new Set(["q-a", "q-b"]),
    });
    expect(evaluation.transitions.find((t) => t.queryId === "q-a")?.kind).toBe("regressed");
    expect(evaluation.transitions.find((t) => t.queryId === "q-paraphrase")?.kind).toBe("lost-hit");
    expect(evaluation.requiredFailures.map((t) => t.queryId)).toEqual(["q-a"]);
    expect(evaluation.primaryFailures.map((t) => t.queryId)).toEqual(["q-a"]);
    expect(evaluation.losses.map((t) => t.queryId)).toEqual(["q-a", "q-paraphrase"]);
    expect(evaluation.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
      "hybrid: primary meanMRR ≥ baseline",
      "hybrid: paraphrase meanRecallAtK ≥ baseline",
      "hybrid: paraphrase meanMRR ≥ baseline",
      "hybrid: paraphrase meanHitRate ≥ baseline",
      "hybrid: required query q-a keeps hit and rank",
      "hybrid: primary query q-a keeps hit and rank",
    ]);
    expect(evaluation.passed).toBe(false);

    const dataset = makeDataset();
    const grouped = summarizeGroups(dataset, actualQueries);
    expect(grouped.primary?.meanHitRate).toBe(1);
    expect(grouped.paraphrases?.meanHitRate).toBe(0);
    expect(
      grouped.groups.find((group) => group.sourceQueryId === "q-a")?.paraphraseVariants,
    ).toHaveLength(1);
    expect(grouped.groups.find((group) => group.sourceQueryId === "q-b")).toBeDefined();
  });

  it("fails a primary aggregate loss even when a paraphrase gain keeps all-query means above the floor", () => {
    const miss: Partial<QueryMeasurement> = {
      hit: false,
      recallAtK: 0,
      reciprocalRank: 0,
      rankedEvidenceIds: [],
    };
    const baselineQueries = [
      measure("q-a"),
      measure("q-b", { recallAtK: 0.5, reciprocalRank: 0.5 }),
      measure("q-paraphrase", {
        required: false,
        paraphraseOf: "q-a",
        ...miss,
      }),
    ];
    const actualQueries = [
      measure("q-a", { recallAtK: 0.5, reciprocalRank: 1 }),
      measure("q-b", { recallAtK: 0.5, reciprocalRank: 0.5 }),
      measure("q-paraphrase", {
        required: false,
        paraphraseOf: "q-a",
        recallAtK: 1,
        reciprocalRank: 1,
      }),
    ];
    const floor = aggregateMetrics(baselineQueries);
    expect(aggregateMetrics(actualQueries).meanRecallAtK).toBeGreaterThanOrEqual(
      floor.meanRecallAtK,
    );
    const evaluation = evaluatePath({
      path: "hybrid",
      baselineQueries,
      actualQueries,
      floor,
      requiredIds: new Set(["q-b"]),
    });
    expect(evaluation.primaryFloor).toEqual(
      aggregateMetrics([baselineQueries[0], baselineQueries[1]] as QueryMeasurement[]),
    );
    expect(evaluation.primaryMetrics).toEqual(
      aggregateMetrics([actualQueries[0], actualQueries[1]] as QueryMeasurement[]),
    );
    expect(evaluation.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
      "hybrid: primary meanRecallAtK ≥ baseline",
      "hybrid: primary query q-a keeps hit and rank",
    ]);
    expect(evaluation.passed).toBe(false);
  });

  it("reports unchanged failures, missing pairs, duplicates, and empty results as failures", () => {
    const miss: Partial<QueryMeasurement> = {
      hit: false,
      recallAtK: 0,
      reciprocalRank: 0,
      rankedEvidenceIds: [],
    };
    const baselineQueries = [measure("q-a"), measure("q-b", miss), measure("q-c")];
    const actualQueries = [measure("q-a"), measure("q-b", miss)];
    const evaluation = evaluatePath({
      path: "bm25",
      baselineQueries,
      actualQueries,
      floor: { meanRecallAtK: 0, meanMRR: 0, meanHitRate: 0 },
      requiredIds: new Set(["q-a"]),
    });
    expect(evaluation.missingPairs).toEqual([{ queryId: "q-c", missing: "actual" }]);
    expect(evaluation.unchangedFailures.map((t) => t.queryId)).toEqual(["q-b"]);
    expect(evaluation.passed).toBe(false);

    const duplicates = evaluatePath({
      path: "bm25",
      baselineQueries: [measure("q-a"), measure("q-a")],
      actualQueries: [measure("q-a")],
      floor: { meanRecallAtK: 0, meanMRR: 0, meanHitRate: 0 },
      requiredIds: new Set(["q-a"]),
    });
    expect(duplicates.passed).toBe(false);
    expect(duplicates.checks.map((check) => check.detail).join("; ")).toContain("duplicate");

    const empty = evaluatePath({
      path: "bm25",
      baselineQueries: [measure("q-a")],
      actualQueries: [],
      floor: { meanRecallAtK: 0, meanMRR: 0, meanHitRate: 0 },
      requiredIds: new Set(["q-a"]),
    });
    expect(empty.passed).toBe(false);
    expect(empty.missingPairs).toEqual([{ queryId: "q-a", missing: "actual" }]);
  });
});

describe("retrieval hit-to-ID mapping", () => {
  it("counts distinct relevant IDs for recall when hits repeat a passage", async () => {
    const dataset = makeDataset({
      queries: [
        makeQuery({
          id: "q-duplicate",
          name: "duplicate hits",
          question: "alpha or beta?",
          relevant: ["p1", "p2"],
          k: 2,
        }),
      ],
    });
    const passageToCorpusId = new Map([["d1", "p1"]]);
    const results = await measureQueries(dataset, passageToCorpusId, async () => [
      { passageId: "d1", excerpt: "alpha" },
      { passageId: "d1", excerpt: "alpha" },
    ]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      queryId: "q-duplicate",
      hit: true,
      recallAtK: 0.5,
      reciprocalRank: 1,
      rankedEvidenceIds: ["p1", "p1"],
      unmappedHits: 0,
    });
  });

  it("maps duplicate corpus text by passage ID without colliding entries", async () => {
    const dataset = makeDataset({
      corpus: [
        { id: "p1", text: "shared retrieval text" },
        { id: "p2", text: "shared retrieval text" },
        { id: "p3", text: "gamma retrieval text" },
      ],
      queries: [
        makeQuery({
          id: "q-shared-text",
          name: "shared corpus text",
          question: "shared retrieval text?",
          relevant: ["p1", "p2"],
          k: 2,
        }),
      ],
    });
    expect(validateRetrievalDataset(dataset)).toEqual([]);
    const passageToCorpusId = new Map([
      ["d1", "p1"],
      ["d2", "p2"],
    ]);
    const results = await measureQueries(dataset, passageToCorpusId, async () => [
      { passageId: "d1", excerpt: "shared retrieval text" },
      { passageId: "d2", excerpt: "shared retrieval text" },
    ]);
    expect(results[0]).toMatchObject({
      queryId: "q-shared-text",
      hit: true,
      recallAtK: 1,
      reciprocalRank: 1,
      rankedEvidenceIds: ["p1", "p2"],
      unmappedHits: 0,
    });
  });

  it("keeps the original rank and counts an earlier unmapped hit", async () => {
    const dataset = makeDataset({
      queries: [
        makeQuery({
          id: "q-unmapped",
          name: "unmapped hit",
          question: "alpha?",
          relevant: ["p1"],
          k: 2,
        }),
      ],
    });
    const passageToCorpusId = new Map([["d2", "p1"]]);
    const results = await measureQueries(dataset, passageToCorpusId, async () => [
      { passageId: "d1", excerpt: "not in corpus" },
      { passageId: "d2", excerpt: "alpha" },
    ]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      queryId: "q-unmapped",
      hit: true,
      recallAtK: 1,
      reciprocalRank: 0.5,
      rankedEvidenceIds: ["p1"],
      unmappedHits: 1,
    });
  });

  it("reports a full unmapped hit count when no hit maps", async () => {
    const dataset = makeDataset({
      queries: [
        makeQuery({
          id: "q-miss",
          name: "all unmapped hits",
          question: "alpha?",
          relevant: ["p1"],
          k: 2,
        }),
      ],
    });
    const results = await measureQueries(dataset, new Map([["d2", "p1"]]), async () => [
      { passageId: "d1", excerpt: "stale" },
      { passageId: "d3", excerpt: "other stale" },
    ]);
    expect(results[0]).toMatchObject({
      queryId: "q-miss",
      hit: false,
      recallAtK: 0,
      reciprocalRank: 0,
      rankedEvidenceIds: [],
      unmappedHits: 2,
    });
  });
});

describe("retrieval evaluation runner and repository fixture", () => {
  it("stops on a legacy baseline with a migration reason and never writes the baseline", async () => {
    const root = mkdtempSync(join(tmpdir(), "do-sift-retrieval-"));
    try {
      mkdirSync(join(root, "evals", "datasets"), { recursive: true });
      mkdirSync(join(root, "evals", "baselines"), { recursive: true });
      const dataset = makeDataset();
      writeFileSync(
        join(root, "evals", "datasets", "retrieval.json"),
        JSON.stringify(dataset),
        "utf8",
      );
      const legacyText = JSON.stringify({
        schemaVersion: 1,
        baselineVersion: 2,
        dataset: "retrieval.json",
        datasetVersion: 1,
        metrics: {
          bm25: { meanRecallAtK: 1, meanMRR: 1, meanHitRate: 1 },
          hybrid: { meanRecallAtK: 1, meanMRR: 1, meanHitRate: 1 },
        },
      });
      const baselinePath = join(root, "evals", "baselines", "retrieval-baseline.json");
      writeFileSync(baselinePath, legacyText, "utf8");
      const result = await runRetrievalEvaluation(root, {
        measure: async () => {
          throw new Error("measurement must not run for a legacy baseline");
        },
      });
      expect(result.evidence).toBeNull();
      expect(result.checks.some((check) => !check.ok)).toBe(true);
      expect(result.checks.map((check) => check.detail).join("; ")).toContain(
        "eval:retrieval-baseline",
      );
      expect(readFileSync(baselinePath, "utf8")).toBe(legacyText);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("matches a valid baseline without writing it and stops on dataset mismatch", async () => {
    const root = mkdtempSync(join(tmpdir(), "do-sift-retrieval-"));
    try {
      mkdirSync(join(root, "evals", "datasets"), { recursive: true });
      mkdirSync(join(root, "evals", "baselines"), { recursive: true });
      const dataset = makeDataset();
      const baseline = makeBaseline(dataset);
      const baselineText = `${JSON.stringify(baseline, null, 2)}\n`;
      const baselinePath = join(root, "evals", "baselines", "retrieval-baseline.json");
      writeFileSync(join(root, "evals", "datasets", "retrieval.json"), JSON.stringify(dataset));
      writeFileSync(baselinePath, baselineText);
      const measurements = {
        bm25: baseline.queries.bm25,
        hybrid: baseline.queries.hybrid,
        evaluator: {
          bm25: bm25EvaluatorIdentity(),
          hybrid: hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K),
        },
      };
      const result = await runRetrievalEvaluation(root, { measure: async () => measurements });
      expect(result.checks.every((check) => check.ok)).toBe(true);
      expect(result.evidence?.passed).toBe(true);
      expect(readFileSync(baselinePath, "utf8")).toBe(baselineText);

      const withUnmapped = {
        ...measurements,
        bm25: measurements.bm25.map((entry) =>
          entry.queryId === "q-a" ? { ...entry, unmappedHits: 1 } : entry,
        ),
      };
      const unmappedResult = await runRetrievalEvaluation(root, {
        measure: async () => withUnmapped,
      });
      expect(unmappedResult.checks.every((check) => check.ok)).toBe(true);
      const unmappedTransition = unmappedResult.evidence?.paths.bm25.transitions.find(
        (entry) => entry.queryId === "q-a",
      );
      expect(unmappedTransition?.actual.unmappedHits).toBe(1);
      const unmappedGroup = unmappedResult.evidence?.paths.bm25.grouped.groups.find(
        (entry) => entry.sourceQueryId === "q-a",
      );
      expect(unmappedGroup?.primary?.unmappedHits).toBe(1);
      expect(readFileSync(baselinePath, "utf8")).toBe(baselineText);

      const mismatched = {
        ...makeBaseline(dataset),
        datasetRevision: dataset.revision + 1,
      };
      writeFileSync(baselinePath, JSON.stringify(mismatched));
      const mismatchResult = await runRetrievalEvaluation(root, {
        measure: async () => {
          throw new Error("measurement must not run for a mismatched baseline");
        },
      });
      expect(mismatchResult.evidence).toBeNull();
      expect(mismatchResult.checks.map((check) => check.detail).join("; ")).toContain(
        "dataset revision",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails primary aggregate floors in the runner when a paraphrase gain masks a primary loss", async () => {
    const root = mkdtempSync(join(tmpdir(), "do-sift-retrieval-"));
    try {
      mkdirSync(join(root, "evals", "datasets"), { recursive: true });
      mkdirSync(join(root, "evals", "baselines"), { recursive: true });
      const dataset = makeDataset({
        queries: [
          makeQuery({
            id: "q-a",
            name: "query A",
            question: "what is alpha?",
            relevant: ["p1"],
            required: false,
          }),
          makeQuery({
            id: "q-b",
            name: "query B",
            question: "what is beta?",
            relevant: ["p2"],
            required: false,
          }),
          makeQuery({
            id: "q-paraphrase",
            name: "paraphrase of A",
            question: "describe alpha",
            relevant: ["p3"],
            required: false,
            paraphraseOf: "q-a",
          }),
        ],
      });
      const baselineQueries = [
        measure("q-a", { required: false }),
        measure("q-b", { required: false }),
        measure("q-paraphrase", {
          required: false,
          paraphraseOf: "q-a",
          hit: false,
          recallAtK: 0,
          reciprocalRank: 0,
          rankedEvidenceIds: [],
        }),
      ];
      const baseline = buildCandidateBaseline({
        dataset,
        bm25: baselineQueries,
        hybrid: baselineQueries,
        evaluatorDigests: {
          bm25: evaluatorDigest(bm25EvaluatorIdentity()),
          hybrid: evaluatorDigest(hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K)),
        },
        recordedAtUtc: "2026-12-24T00:00:00Z",
      });
      const baselinePath = join(root, "evals", "baselines", "retrieval-baseline.json");
      writeFileSync(join(root, "evals", "datasets", "retrieval.json"), JSON.stringify(dataset));
      writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
      const actualQueries = [
        measure("q-a", { required: false, recallAtK: 0.5, reciprocalRank: 1 }),
        measure("q-b", { required: false }),
        measure("q-paraphrase", {
          required: false,
          paraphraseOf: "q-a",
          recallAtK: 1,
          reciprocalRank: 1,
        }),
      ];
      const result = await runRetrievalEvaluation(root, {
        measure: async () => ({
          bm25: actualQueries,
          hybrid: actualQueries,
          evaluator: {
            bm25: bm25EvaluatorIdentity(),
            hybrid: hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K),
          },
        }),
      });
      expect(result.evidence?.passed).toBe(false);
      expect(result.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
        "bm25: primary meanRecallAtK ≥ baseline",
        "bm25: primary query q-a keeps hit and rank",
        "hybrid: primary meanRecallAtK ≥ baseline",
        "hybrid: primary query q-a keeps hit and rank",
      ]);
      expect(result.evidence?.paths.bm25.primaryFloor).toEqual({
        meanRecallAtK: 1,
        meanMRR: 1,
        meanHitRate: 1,
      });
      expect(result.evidence?.paths.bm25.primaryMetrics?.meanRecallAtK).toBeCloseTo(0.75, 12);
      expect(result.evidence?.paths.hybrid.primaryMetrics?.meanRecallAtK).toBeCloseTo(0.75, 12);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails a non-required primary hit or rank loss in the runner when floors hold", async () => {
    const root = mkdtempSync(join(tmpdir(), "do-sift-retrieval-"));
    try {
      mkdirSync(join(root, "evals", "datasets"), { recursive: true });
      mkdirSync(join(root, "evals", "baselines"), { recursive: true });
      const dataset = makeDataset({
        queries: [
          makeQuery({
            id: "q-a",
            name: "query A",
            question: "what is alpha?",
            relevant: ["p1"],
            required: false,
          }),
          makeQuery({
            id: "q-b",
            name: "query B",
            question: "what is beta?",
            relevant: ["p2"],
            required: false,
          }),
          makeQuery({
            id: "q-c",
            name: "query C",
            question: "what is gamma?",
            relevant: ["p3"],
            required: false,
          }),
        ],
      });
      const miss: Partial<QueryMeasurement> = {
        hit: false,
        recallAtK: 0,
        reciprocalRank: 0,
        rankedEvidenceIds: [],
      };
      const baselineQueries = [
        measure("q-a", { required: false, recallAtK: 0.5, reciprocalRank: 0.5 }),
        measure("q-b", { required: false, recallAtK: 0.5, reciprocalRank: 0.5 }),
        measure("q-c", { required: false, ...miss }),
      ];
      const baseline = buildCandidateBaseline({
        dataset,
        bm25: baselineQueries,
        hybrid: baselineQueries,
        evaluatorDigests: {
          bm25: evaluatorDigest(bm25EvaluatorIdentity()),
          hybrid: evaluatorDigest(hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K)),
        },
        recordedAtUtc: "2026-12-24T00:00:00Z",
      });
      writeFileSync(join(root, "evals", "datasets", "retrieval.json"), JSON.stringify(dataset));
      writeFileSync(
        join(root, "evals", "baselines", "retrieval-baseline.json"),
        `${JSON.stringify(baseline, null, 2)}\n`,
      );
      const measureActual = async (actualQueries: QueryMeasurement[]) => ({
        bm25: actualQueries,
        hybrid: actualQueries,
        evaluator: {
          bm25: bm25EvaluatorIdentity(),
          hybrid: hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K),
        },
      });
      const hitLoss = await runRetrievalEvaluation(root, {
        measure: () =>
          measureActual([
            measure("q-a", { required: false, ...miss }),
            measure("q-b", { required: false, recallAtK: 1, reciprocalRank: 1 }),
            measure("q-c", { required: false, recallAtK: 1, reciprocalRank: 1 }),
          ]),
      });
      expect(hitLoss.evidence?.passed).toBe(false);
      expect(hitLoss.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
        "bm25: primary query q-a keeps hit and rank",
        "hybrid: primary query q-a keeps hit and rank",
      ]);
      for (const path of ["bm25", "hybrid"] as const) {
        expect(hitLoss.evidence?.paths[path].primaryFailures).toEqual(["q-a"]);
        expect(hitLoss.evidence?.paths[path].requiredFailures).toEqual([]);
      }

      const rankLoss = await runRetrievalEvaluation(root, {
        measure: () =>
          measureActual([
            measure("q-a", { required: false, recallAtK: 0.5, reciprocalRank: 0.25 }),
            measure("q-b", { required: false, recallAtK: 1, reciprocalRank: 1 }),
            measure("q-c", { required: false, recallAtK: 1, reciprocalRank: 1 }),
          ]),
      });
      expect(rankLoss.evidence?.passed).toBe(false);
      expect(rankLoss.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
        "bm25: primary query q-a keeps hit and rank",
        "hybrid: primary query q-a keeps hit and rank",
      ]);
      for (const path of ["bm25", "hybrid"] as const) {
        expect(rankLoss.evidence?.paths[path].primaryFailures).toEqual(["q-a"]);
        expect(rankLoss.evidence?.paths[path].requiredFailures).toEqual([]);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails paraphrase aggregate floors in the runner when primary gains mask a paraphrase loss", async () => {
    const root = mkdtempSync(join(tmpdir(), "do-sift-retrieval-"));
    try {
      mkdirSync(join(root, "evals", "datasets"), { recursive: true });
      mkdirSync(join(root, "evals", "baselines"), { recursive: true });
      const dataset = makeDataset({
        queries: [
          makeQuery({
            id: "q-a",
            name: "query A",
            question: "what is alpha?",
            relevant: ["p1"],
            required: false,
          }),
          makeQuery({
            id: "q-b",
            name: "query B",
            question: "what is beta?",
            relevant: ["p2"],
            required: false,
          }),
          makeQuery({
            id: "q-c",
            name: "query C",
            question: "what is gamma?",
            relevant: ["p3"],
            required: false,
          }),
          makeQuery({
            id: "q-d",
            name: "query D",
            question: "what is delta?",
            relevant: ["p1"],
            required: false,
          }),
          makeQuery({
            id: "q-a-1",
            name: "paraphrase of A",
            question: "describe alpha",
            relevant: ["p1"],
            required: false,
            paraphraseOf: "q-a",
          }),
          makeQuery({
            id: "q-b-1",
            name: "paraphrase of B",
            question: "describe beta",
            relevant: ["p2"],
            required: false,
            paraphraseOf: "q-b",
          }),
        ],
      });
      const miss: Partial<QueryMeasurement> = {
        hit: false,
        recallAtK: 0,
        reciprocalRank: 0,
        rankedEvidenceIds: [],
      };
      const baselineQueries = [
        measure("q-a", { required: false, recallAtK: 0.5, reciprocalRank: 0.5 }),
        measure("q-b", { required: false, recallAtK: 0.5, reciprocalRank: 0.5 }),
        measure("q-c", { required: false, ...miss }),
        measure("q-d", { required: false, ...miss }),
        measure("q-a-1", { required: false, paraphraseOf: "q-a", recallAtK: 1, reciprocalRank: 1 }),
        measure("q-b-1", { required: false, paraphraseOf: "q-b", recallAtK: 1, reciprocalRank: 1 }),
      ];
      const baseline = buildCandidateBaseline({
        dataset,
        bm25: baselineQueries,
        hybrid: baselineQueries,
        evaluatorDigests: {
          bm25: evaluatorDigest(bm25EvaluatorIdentity()),
          hybrid: evaluatorDigest(hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K)),
        },
        recordedAtUtc: "2026-12-25T00:00:00Z",
      });
      writeFileSync(join(root, "evals", "datasets", "retrieval.json"), JSON.stringify(dataset));
      writeFileSync(
        join(root, "evals", "baselines", "retrieval-baseline.json"),
        `${JSON.stringify(baseline, null, 2)}\n`,
      );
      const actualQueries = [
        measure("q-a", { required: false, recallAtK: 1, reciprocalRank: 1 }),
        measure("q-b", { required: false, recallAtK: 1, reciprocalRank: 1 }),
        measure("q-c", { required: false, recallAtK: 1, reciprocalRank: 1 }),
        measure("q-d", { required: false, recallAtK: 1, reciprocalRank: 1 }),
        measure("q-a-1", { required: false, paraphraseOf: "q-a", ...miss }),
        measure("q-b-1", { required: false, paraphraseOf: "q-b", ...miss }),
      ];
      const result = await runRetrievalEvaluation(root, {
        measure: async () => ({
          bm25: actualQueries,
          hybrid: actualQueries,
          evaluator: {
            bm25: bm25EvaluatorIdentity(),
            hybrid: hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K),
          },
        }),
      });
      expect(result.evidence?.passed).toBe(false);
      expect(result.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
        "bm25: paraphrase meanRecallAtK ≥ baseline",
        "bm25: paraphrase meanMRR ≥ baseline",
        "bm25: paraphrase meanHitRate ≥ baseline",
        "hybrid: paraphrase meanRecallAtK ≥ baseline",
        "hybrid: paraphrase meanMRR ≥ baseline",
        "hybrid: paraphrase meanHitRate ≥ baseline",
      ]);
      for (const path of ["bm25", "hybrid"] as const) {
        expect(result.evidence?.paths[path].paraphraseFloor).toEqual({
          meanRecallAtK: 1,
          meanMRR: 1,
          meanHitRate: 1,
        });
        expect(result.evidence?.paths[path].paraphraseMetrics).toEqual({
          meanRecallAtK: 0,
          meanMRR: 0,
          meanHitRate: 0,
        });
        expect(result.evidence?.paths[path].primaryFailures).toEqual([]);
        expect(result.evidence?.paths[path].requiredFailures).toEqual([]);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps the committed dataset and baseline identities aligned and reproduces v2 aggregates", () => {
    const datasetRaw = JSON.parse(
      readFileSync(join(ROOT, "evals", "datasets", "retrieval.json"), "utf8"),
    ) as unknown;
    expect(validateRetrievalDataset(datasetRaw)).toEqual([]);
    const dataset = datasetRaw as RetrievalDataset;
    const baselineRaw = JSON.parse(
      readFileSync(join(ROOT, "evals", "baselines", "retrieval-baseline.json"), "utf8"),
    ) as unknown;
    const validation = validateBaseline(baselineRaw);
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    const baseline = validation.baseline;
    expect(baseline.baselineVersion).toBe(4);
    expect(baseline.queries.bm25.every((entry) => entry.unmappedHits === 0)).toBe(true);
    expect(baseline.queries.hybrid.every((entry) => entry.unmappedHits === 0)).toBe(true);
    const digests = {
      bm25: evaluatorDigest(bm25EvaluatorIdentity()),
      hybrid: evaluatorDigest(hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K)),
    };
    expect(identityMismatches(dataset, digests, baseline)).toEqual({ bm25: null, hybrid: null });
    expect(baseline.metrics.bm25).toEqual(aggregateMetrics(baseline.queries.bm25));
    expect(baseline.metrics.hybrid).toEqual(aggregateMetrics(baseline.queries.hybrid));
    expect(baseline.metrics.bm25.meanRecallAtK).toBeCloseTo(0.75, 12);
    expect(baseline.metrics.bm25.meanMRR).toBeCloseTo(0.8035714285714286, 12);
    expect(baseline.metrics.bm25.meanHitRate).toBeCloseTo(0.8571428571428571, 12);
    expect(baseline.metrics.hybrid.meanRecallAtK).toBeCloseTo(0.8214285714285714, 12);
    expect(baseline.metrics.hybrid.meanMRR).toBeCloseTo(0.8333333333333333, 12);
    expect(baseline.metrics.hybrid.meanHitRate).toBeCloseTo(0.9285714285714286, 12);
    const requiredIds = new Set(
      dataset.queries.filter((query) => query.required).map((query) => query.id),
    );
    for (const path of ["bm25", "hybrid"] as const) {
      const evaluation = evaluatePath({
        path,
        baselineQueries: baseline.queries[path],
        actualQueries: baseline.queries[path],
        floor: baseline.metrics[path],
        requiredIds,
      });
      expect(evaluation.missingPairs).toEqual([]);
      expect(evaluation.requiredFailures).toEqual([]);
      expect(evaluation.passed).toBe(true);
    }
  });
});

describe("retrieval baseline candidate review diff", () => {
  it("shows identity, metadata, metric deltas, and per-query changes", () => {
    const dataset = makeDataset();
    const existing = makeBaseline(dataset);
    const candidateDataset = makeDataset({ revision: 3 });
    const miss: Partial<QueryMeasurement> = {
      hit: false,
      recallAtK: 0,
      reciprocalRank: 0,
      rankedEvidenceIds: [],
    };
    const candidate = buildBaselineWith(
      candidateDataset,
      [
        measure("q-a", { ...miss, unmappedHits: 1 }),
        measure("q-b", { recallAtK: 0.5, reciprocalRank: 0.5, rankedEvidenceIds: ["p2", "p1"] }),
        measure("q-c"),
      ],
      [measure("q-a"), measure("q-b")],
      "2026-12-25T12:00:00.000Z",
      5,
    );
    expect(formatBaselineCandidateDiff(existing, candidate)).toBe(
      [
        "retrieval baseline candidate diff:",
        "identity:",
        "  baselineVersion: 4 -> 5",
        "  datasetRevision: 2 -> 3",
        "metadata:",
        "  recordedAtUtc: 2026-12-16T00:00:00Z -> 2026-12-25T12:00:00.000Z",
        "metrics:",
        "  bm25.meanRecallAtK: 1 -> 0.5 (-0.5)",
        "  bm25.meanMRR: 1 -> 0.5 (-0.5)",
        "  bm25.meanHitRate: 1 -> 0.6666666666666666 (-0.333333)",
        "  bm25.primary.meanRecallAtK: 1 -> 0.5 (-0.5)",
        "  bm25.primary.meanMRR: 1 -> 0.5 (-0.5)",
        "  bm25.primary.meanHitRate: 1 -> 0.6666666666666666 (-0.333333)",
        "queries:",
        "  bm25/q-a:",
        "    hit: true -> false",
        "    recallAtK: 1 -> 0",
        "    reciprocalRank: 1 -> 0",
        '    rankedEvidenceIds: ["p1"] -> []',
        "    unmappedHits: 0 -> 1",
        "  bm25/q-b:",
        "    recallAtK: 1 -> 0.5",
        "    reciprocalRank: 1 -> 0.5",
        '    rankedEvidenceIds: ["p1"] -> ["p2","p1"]',
        '  bm25/q-c: added (hit=true recallAtK=1 reciprocalRank=1 rankedEvidenceIds=["p1"] unmappedHits=0 k=2 required=true)',
      ].join("\n"),
    );
  });

  it("reports k, required, paraphrase, added, and removed query changes", () => {
    const dataset = makeDataset();
    const existing = buildBaselineWith(
      dataset,
      [measure("q-b", { rankedEvidenceIds: ["p2"] }), measure("q-a")],
      [measure("q-a"), measure("q-b")],
    );
    const candidate = buildBaselineWith(
      dataset,
      [measure("q-a", { k: 4, required: false, paraphraseOf: "q-b" }), measure("q-c")],
      [measure("q-a"), measure("q-b")],
    );
    expect(formatBaselineCandidateDiff(existing, candidate)).toBe(
      [
        "retrieval baseline candidate diff:",
        "identity: unchanged",
        "metadata: unchanged",
        "metrics:",
        "  bm25.paraphrase.meanRecallAtK: (none) -> 1",
        "  bm25.paraphrase.meanMRR: (none) -> 1",
        "  bm25.paraphrase.meanHitRate: (none) -> 1",
        "queries:",
        "  bm25/q-a:",
        "    k: 2 -> 4",
        "    required: true -> false",
        "    paraphraseOf: (none) -> q-b",
        '  bm25/q-b: removed (hit=true recallAtK=1 reciprocalRank=1 rankedEvidenceIds=["p2"] unmappedHits=0 k=2 required=true)',
        '  bm25/q-c: added (hit=true recallAtK=1 reciprocalRank=1 rankedEvidenceIds=["p1"] unmappedHits=0 k=2 required=true)',
      ].join("\n"),
    );
  });

  it("reports every section unchanged when the candidate content matches", () => {
    const dataset = makeDataset();
    const baseline = makeBaseline(dataset);
    expect(formatBaselineCandidateDiff(baseline, makeBaseline(dataset))).toBe(
      [
        "retrieval baseline candidate diff:",
        "identity: unchanged",
        "metadata: unchanged",
        "metrics: unchanged",
        "queries: unchanged",
      ].join("\n"),
    );
  });

  it("reports primary and paraphrase group metric changes when all-query metrics stay the same", () => {
    const dataset = makeDataset({
      queries: [
        makeQuery({
          id: "q-a",
          name: "query A",
          question: "what is alpha?",
          relevant: ["p1"],
          required: true,
        }),
        makeQuery({
          id: "q-b",
          name: "query B",
          question: "what is beta?",
          relevant: ["p2"],
          required: true,
        }),
        makeQuery({
          id: "q-pa",
          name: "paraphrase of A",
          question: "describe alpha",
          relevant: ["p1"],
          paraphraseOf: "q-a",
        }),
        makeQuery({
          id: "q-pb",
          name: "paraphrase of B",
          question: "describe beta",
          relevant: ["p2"],
          paraphraseOf: "q-b",
        }),
      ],
    });
    const miss: Partial<QueryMeasurement> = {
      hit: false,
      recallAtK: 0,
      reciprocalRank: 0,
      rankedEvidenceIds: [],
    };
    const existing = buildBaselineWith(
      dataset,
      [
        measure("q-a"),
        measure("q-b"),
        measure("q-pa", { ...miss, paraphraseOf: "q-a" }),
        measure("q-pb", { ...miss, paraphraseOf: "q-b" }),
      ],
      [
        measure("q-a"),
        measure("q-b"),
        measure("q-pa", { paraphraseOf: "q-a" }),
        measure("q-pb", { paraphraseOf: "q-b" }),
      ],
    );
    const candidate = buildBaselineWith(
      dataset,
      [
        measure("q-a", miss),
        measure("q-b"),
        measure("q-pa", { paraphraseOf: "q-a" }),
        measure("q-pb", { ...miss, paraphraseOf: "q-b" }),
      ],
      [
        measure("q-a"),
        measure("q-b"),
        measure("q-pa", { paraphraseOf: "q-a" }),
        measure("q-pb", { paraphraseOf: "q-b" }),
      ],
    );
    const diff = formatBaselineCandidateDiff(existing, candidate);
    expect(diff).toContain(
      [
        "metrics:",
        "  bm25.primary.meanRecallAtK: 1 -> 0.5 (-0.5)",
        "  bm25.primary.meanMRR: 1 -> 0.5 (-0.5)",
        "  bm25.primary.meanHitRate: 1 -> 0.5 (-0.5)",
        "  bm25.paraphrase.meanRecallAtK: 0 -> 0.5 (+0.5)",
        "  bm25.paraphrase.meanMRR: 0 -> 0.5 (+0.5)",
        "  bm25.paraphrase.meanHitRate: 0 -> 0.5 (+0.5)",
        "queries:",
      ].join("\n"),
    );
    expect(diff).not.toContain("  bm25.meanRecallAtK");
    expect(diff).not.toContain("  bm25.meanMRR");
    expect(diff).not.toContain("  bm25.meanHitRate");
  });

  it("shows (none) metric transitions when a paraphrase group appears or disappears", () => {
    const dataset = makeDataset({
      queries: [
        makeQuery({
          id: "q-a",
          name: "query A",
          question: "what is alpha?",
          relevant: ["p1"],
          required: true,
        }),
        makeQuery({
          id: "q-pa",
          name: "paraphrase of A",
          question: "describe alpha",
          relevant: ["p1"],
          paraphraseOf: "q-a",
        }),
      ],
    });
    const existing = buildBaselineWith(
      dataset,
      [measure("q-a"), measure("q-pa")],
      [measure("q-a"), measure("q-pa", { paraphraseOf: "q-a" })],
    );
    const candidate = buildBaselineWith(
      dataset,
      [measure("q-a"), measure("q-pa", { paraphraseOf: "q-a" })],
      [measure("q-a"), measure("q-pa")],
    );
    const diff = formatBaselineCandidateDiff(existing, candidate);
    expect(diff).toContain(
      [
        "metrics:",
        "  bm25.paraphrase.meanRecallAtK: (none) -> 1",
        "  bm25.paraphrase.meanMRR: (none) -> 1",
        "  bm25.paraphrase.meanHitRate: (none) -> 1",
        "  hybrid.paraphrase.meanRecallAtK: 1 -> (none)",
        "  hybrid.paraphrase.meanMRR: 1 -> (none)",
        "  hybrid.paraphrase.meanHitRate: 1 -> (none)",
        "queries:",
      ].join("\n"),
    );
  });

  it("prints the candidate JSON to stdout and the review diff to stderr without writing the baseline", async () => {
    const root = mkdtempSync(join(tmpdir(), "do-sift-retrieval-baseline-"));
    try {
      mkdirSync(join(root, "evals", "datasets"), { recursive: true });
      mkdirSync(join(root, "evals", "baselines"), { recursive: true });
      const dataset = makeDataset({
        queries: [
          makeQuery({
            id: "q-a",
            name: "query A",
            question: "what is alpha?",
            relevant: ["p1"],
            required: true,
          }),
          makeQuery({
            id: "q-b",
            name: "query B",
            question: "what is beta?",
            relevant: ["p2"],
            required: true,
          }),
        ],
      });
      const existing = buildBaselineWith(
        dataset,
        [measure("q-a"), measure("q-b")],
        [measure("q-a"), measure("q-b")],
      );
      const existingText = `${JSON.stringify(existing, null, 2)}\n`;
      const baselinePath = join(root, "evals", "baselines", "retrieval-baseline.json");
      writeFileSync(join(root, "evals", "datasets", "retrieval.json"), JSON.stringify(dataset));
      writeFileSync(baselinePath, existingText);
      const miss: Partial<QueryMeasurement> = {
        hit: false,
        recallAtK: 0,
        reciprocalRank: 0,
        rankedEvidenceIds: [],
      };
      const measurements = {
        bm25: [measure("q-a", miss), measure("q-b")],
        hybrid: [measure("q-a"), measure("q-b")],
        evaluator: {
          bm25: bm25EvaluatorIdentity(),
          hybrid: hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K),
        },
      };
      const result = await runRetrievalBaselineCandidate(root, {
        measure: async () => measurements,
        recordedAtUtc: "2026-12-25T12:00:00.000Z",
      });
      expect(result.exitCode).toBe(0);
      const parsed = JSON.parse(result.stdout) as unknown;
      const validation = validateBaseline(parsed);
      expect(validation.ok).toBe(true);
      if (validation.ok) {
        expect(validation.baseline.recordedAtUtc).toBe("2026-12-25T12:00:00.000Z");
        expect(validation.baseline.metrics.bm25).toEqual({
          meanRecallAtK: 0.5,
          meanMRR: 0.5,
          meanHitRate: 0.5,
        });
      }
      expect(result.stderr).toContain("retrieval baseline candidate diff:");
      expect(result.stderr).toContain("  bm25.meanRecallAtK: 1 -> 0.5 (-0.5)");
      expect(result.stderr).toContain("  bm25.primary.meanRecallAtK: 1 -> 0.5 (-0.5)");
      expect(result.stderr).toContain("  bm25/q-a:");
      expect(result.stderr).toContain('    rankedEvidenceIds: ["p1"] -> []');
      expect(readFileSync(baselinePath, "utf8")).toBe(existingText);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("still emits the candidate when the existing baseline is missing or legacy", async () => {
    const root = mkdtempSync(join(tmpdir(), "do-sift-retrieval-baseline-"));
    try {
      mkdirSync(join(root, "evals", "datasets"), { recursive: true });
      mkdirSync(join(root, "evals", "baselines"), { recursive: true });
      const dataset = makeDataset({
        queries: [
          makeQuery({
            id: "q-a",
            name: "query A",
            question: "what is alpha?",
            relevant: ["p1"],
            required: true,
          }),
          makeQuery({
            id: "q-b",
            name: "query B",
            question: "what is beta?",
            relevant: ["p2"],
            required: true,
          }),
        ],
      });
      const baselinePath = join(root, "evals", "baselines", "retrieval-baseline.json");
      writeFileSync(join(root, "evals", "datasets", "retrieval.json"), JSON.stringify(dataset));
      const measurements = {
        bm25: [measure("q-a"), measure("q-b")],
        hybrid: [measure("q-a"), measure("q-b")],
        evaluator: {
          bm25: bm25EvaluatorIdentity(),
          hybrid: hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K),
        },
      };
      const measureActual = async () => measurements;
      const missing = await runRetrievalBaselineCandidate(root, {
        measure: measureActual,
        recordedAtUtc: "2026-12-25T12:00:00.000Z",
      });
      expect(missing.exitCode).toBe(0);
      expect(validateBaseline(JSON.parse(missing.stdout) as unknown).ok).toBe(true);
      expect(missing.stderr).toContain("no existing baseline");
      expect(missing.stderr).toContain("candidate is new");
      expect(existsSync(baselinePath)).toBe(false);

      const legacyText = JSON.stringify({
        schemaVersion: 1,
        baselineVersion: 2,
        dataset: "retrieval.json",
        datasetVersion: 1,
        metrics: {
          bm25: { meanRecallAtK: 1, meanMRR: 1, meanHitRate: 1 },
          hybrid: { meanRecallAtK: 1, meanMRR: 1, meanHitRate: 1 },
        },
      });
      writeFileSync(baselinePath, legacyText);
      const legacy = await runRetrievalBaselineCandidate(root, {
        measure: measureActual,
        recordedAtUtc: "2026-12-25T12:00:00.000Z",
      });
      expect(legacy.exitCode).toBe(0);
      expect(validateBaseline(JSON.parse(legacy.stdout) as unknown).ok).toBe(true);
      expect(legacy.stderr).toContain("legacy");
      expect(legacy.stderr).toContain("emitting candidate without a diff");
      expect(readFileSync(baselinePath, "utf8")).toBe(legacyText);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("retrieval baseline guarded apply", () => {
  it("reports reconfirm mismatches for changed measurements and identity but ignores recordedAtUtc", () => {
    const dataset = makeDataset();
    const saved = buildBaselineWith(
      dataset,
      [measure("q-a"), measure("q-b")],
      [measure("q-a"), measure("q-b")],
      "2026-12-25T12:00:00.000Z",
    );
    const measured = buildBaselineWith(
      dataset,
      [measure("q-a"), measure("q-b")],
      [measure("q-a"), measure("q-b")],
      "2026-12-26T12:00:00.000Z",
    );
    expect(reconfirmMismatches(saved, measured)).toEqual([]);

    const changed = buildBaselineWith(
      dataset,
      [
        measure("q-a", {
          hit: false,
          recallAtK: 0,
          reciprocalRank: 0,
          rankedEvidenceIds: [],
        }),
        measure("q-b"),
      ],
      [measure("q-a"), measure("q-b")],
      "2026-12-25T12:00:00.000Z",
    );
    const otherDigest = "0".repeat(64);
    changed.evaluatorDigests.hybrid = otherDigest;
    changed.note = "edited after measuring";
    const mismatches = reconfirmMismatches(saved, changed);
    expect(mismatches).toContain(
      `evaluatorDigests.hybrid: saved=${saved.evaluatorDigests.hybrid} measured=${otherDigest}`,
    );
    expect(mismatches).toContain(`note: saved=${saved.note} measured=edited after measuring`);
    expect(mismatches).toContain("metrics.bm25.meanRecallAtK: saved=1 measured=0.5");
    expect(mismatches).toContain("metrics.bm25.meanMRR: saved=1 measured=0.5");
    expect(mismatches).toContain("metrics.bm25.meanHitRate: saved=1 measured=0.5");
    expect(mismatches).toContain("queries.bm25/q-a.hit: saved=true measured=false");
    expect(mismatches).toContain('queries.bm25/q-a.rankedEvidenceIds: saved=["p1"] measured=[]');
    expect(mismatches.some((line) => line.includes("recordedAtUtc"))).toBe(false);
  });

  it("requires a candidate path and only enables writes with --apply", () => {
    expect(parseRetrievalBaselineApplyArgs(["candidate.json", "--apply"])).toEqual({
      ok: true,
      candidatePath: "candidate.json",
      apply: true,
    });
    expect(parseRetrievalBaselineApplyArgs(["--apply", "candidate.json"])).toEqual({
      ok: true,
      candidatePath: "candidate.json",
      apply: true,
    });
    expect(parseRetrievalBaselineApplyArgs(["candidate.json"])).toEqual({
      ok: true,
      candidatePath: "candidate.json",
      apply: false,
    });
    const missing = parseRetrievalBaselineApplyArgs(["--apply"]);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain("usage:");
    const unknown = parseRetrievalBaselineApplyArgs(["candidate.json", "--force"]);
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error).toContain("unknown argument --force");
    const extra = parseRetrievalBaselineApplyArgs(["one.json", "two.json"]);
    expect(extra.ok).toBe(false);
    if (!extra.ok) expect(extra.error).toContain("extra argument two.json");
  });

  it("dry-runs by default, shows the diff, and writes atomically only with --apply", async () => {
    const root = mkdtempSync(join(tmpdir(), "do-sift-retrieval-apply-"));
    try {
      mkdirSync(join(root, "evals", "datasets"), { recursive: true });
      mkdirSync(join(root, "evals", "baselines"), { recursive: true });
      const dataset = makeDataset();
      writeFileSync(join(root, "evals", "datasets", "retrieval.json"), JSON.stringify(dataset));
      const existing = buildBaselineWith(
        dataset,
        [measure("q-a"), measure("q-b")],
        [measure("q-a"), measure("q-b")],
      );
      const existingText = `${JSON.stringify(existing, null, 2)}\n`;
      const baselinePath = join(root, "evals", "baselines", "retrieval-baseline.json");
      writeFileSync(baselinePath, existingText);
      const measurements = {
        bm25: [measure("q-a"), measure("q-b")],
        hybrid: [measure("q-a", { recallAtK: 0.5, reciprocalRank: 0.5 }), measure("q-b")],
        evaluator: {
          bm25: bm25EvaluatorIdentity(),
          hybrid: hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K),
        },
      };
      const measureActual = async () => measurements;
      const candidateRun = await runRetrievalBaselineCandidate(root, {
        measure: measureActual,
        recordedAtUtc: "2026-12-25T12:00:00.000Z",
      });
      expect(candidateRun.exitCode).toBe(0);
      writeFileSync(join(root, "candidate.json"), candidateRun.stdout);

      const dryRun = await runRetrievalBaselineApply(root, "candidate.json", {
        measure: measureActual,
      });
      expect(dryRun.exitCode).toBe(0);
      expect(dryRun.stderr).toBe("");
      expect(dryRun.stdout).toContain("retrieval baseline candidate diff:");
      expect(dryRun.stdout).toContain("  hybrid.meanRecallAtK: 1 -> 0.75 (-0.25)");
      expect(dryRun.stdout).toContain("  hybrid.primary.meanMRR: 1 -> 0.75 (-0.25)");
      expect(dryRun.stdout).toContain("pass --apply to write");
      expect(readFileSync(baselinePath, "utf8")).toBe(existingText);
      expect(readdirSync(join(root, "evals", "baselines"))).toEqual(["retrieval-baseline.json"]);

      const applied = await runRetrievalBaselineApply(root, "candidate.json", {
        apply: true,
        measure: measureActual,
      });
      expect(applied.exitCode).toBe(0);
      expect(applied.stderr).toBe("");
      expect(applied.stdout).toContain("retrieval baseline candidate diff:");
      expect(applied.stdout).toContain("retrieval baseline apply: wrote");
      expect(readFileSync(baselinePath, "utf8")).toBe(candidateRun.stdout);
      expect(readdirSync(join(root, "evals", "baselines"))).toEqual(["retrieval-baseline.json"]);
      const validation = validateBaseline(
        JSON.parse(readFileSync(baselinePath, "utf8")) as unknown,
      );
      expect(validation.ok).toBe(true);
      if (validation.ok) {
        expect(validation.baseline.recordedAtUtc).toBe("2026-12-25T12:00:00.000Z");
        expect(validation.baseline.queries.hybrid[0]).toMatchObject({
          queryId: "q-a",
          recallAtK: 0.5,
          reciprocalRank: 0.5,
        });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("applies a confirmed candidate when no baseline exists yet", async () => {
    const root = mkdtempSync(join(tmpdir(), "do-sift-retrieval-apply-new-"));
    try {
      mkdirSync(join(root, "evals", "datasets"), { recursive: true });
      mkdirSync(join(root, "evals", "baselines"), { recursive: true });
      const dataset = makeDataset();
      writeFileSync(join(root, "evals", "datasets", "retrieval.json"), JSON.stringify(dataset));
      const measurements = {
        bm25: [measure("q-a"), measure("q-b")],
        hybrid: [measure("q-a"), measure("q-b")],
        evaluator: {
          bm25: bm25EvaluatorIdentity(),
          hybrid: hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K),
        },
      };
      const measureActual = async () => measurements;
      const candidateRun = await runRetrievalBaselineCandidate(root, {
        measure: measureActual,
        recordedAtUtc: "2026-12-25T12:00:00.000Z",
      });
      expect(candidateRun.stderr).toContain("no existing baseline");
      writeFileSync(join(root, "candidate.json"), candidateRun.stdout);
      const baselinePath = join(root, "evals", "baselines", "retrieval-baseline.json");

      const dryRun = await runRetrievalBaselineApply(root, "candidate.json", {
        measure: measureActual,
      });
      expect(dryRun.exitCode).toBe(0);
      expect(dryRun.stdout).toContain("retrieval baseline apply: no existing baseline");
      expect(dryRun.stdout).toContain("pass --apply to write");
      expect(existsSync(baselinePath)).toBe(false);

      const applied = await runRetrievalBaselineApply(root, "candidate.json", {
        apply: true,
        measure: measureActual,
      });
      expect(applied.exitCode).toBe(0);
      expect(applied.stdout).toContain("retrieval baseline apply: wrote");
      expect(readFileSync(baselinePath, "utf8")).toBe(candidateRun.stdout);
      expect(readdirSync(join(root, "evals", "baselines"))).toEqual(["retrieval-baseline.json"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses to apply a stale candidate when measurements or identity no longer match", async () => {
    const root = mkdtempSync(join(tmpdir(), "do-sift-retrieval-apply-stale-"));
    try {
      mkdirSync(join(root, "evals", "datasets"), { recursive: true });
      mkdirSync(join(root, "evals", "baselines"), { recursive: true });
      const dataset = makeDataset();
      const datasetPath = join(root, "evals", "datasets", "retrieval.json");
      writeFileSync(datasetPath, JSON.stringify(dataset));
      const existing = buildBaselineWith(
        dataset,
        [measure("q-a"), measure("q-b")],
        [measure("q-a"), measure("q-b")],
      );
      const existingText = `${JSON.stringify(existing, null, 2)}\n`;
      const baselinePath = join(root, "evals", "baselines", "retrieval-baseline.json");
      writeFileSync(baselinePath, existingText);
      const savedMeasurements = {
        bm25: [measure("q-a"), measure("q-b")],
        hybrid: [measure("q-a"), measure("q-b")],
        evaluator: {
          bm25: bm25EvaluatorIdentity(),
          hybrid: hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K),
        },
      };
      const candidateRun = await runRetrievalBaselineCandidate(root, {
        measure: async () => savedMeasurements,
        recordedAtUtc: "2026-12-25T12:00:00.000Z",
      });
      writeFileSync(join(root, "candidate.json"), candidateRun.stdout);

      const miss: Partial<QueryMeasurement> = {
        hit: false,
        recallAtK: 0,
        reciprocalRank: 0,
        rankedEvidenceIds: [],
      };
      const changedMeasurement = await runRetrievalBaselineApply(root, "candidate.json", {
        apply: true,
        measure: async () => ({
          ...savedMeasurements,
          bm25: [measure("q-a", miss), measure("q-b")],
        }),
      });
      expect(changedMeasurement.exitCode).toBe(1);
      expect(changedMeasurement.stdout).toBe("");
      expect(changedMeasurement.stderr).toContain(
        "saved candidate does not match a fresh measurement",
      );
      expect(changedMeasurement.stderr).toContain(
        "queries.bm25/q-a.hit: saved=true measured=false",
      );
      expect(readFileSync(baselinePath, "utf8")).toBe(existingText);

      writeFileSync(datasetPath, JSON.stringify({ ...dataset, revision: dataset.revision + 1 }));
      const staleDataset = await runRetrievalBaselineApply(root, "candidate.json", {
        apply: true,
        measure: async () => savedMeasurements,
      });
      expect(staleDataset.exitCode).toBe(1);
      expect(staleDataset.stderr).toContain("datasetRevision: saved=2 measured=3");
      expect(readFileSync(baselinePath, "utf8")).toBe(existingText);

      writeFileSync(datasetPath, JSON.stringify(dataset));
      const staleEvaluator = await runRetrievalBaselineApply(root, "candidate.json", {
        apply: true,
        measure: async () => ({
          ...savedMeasurements,
          evaluator: {
            bm25: bm25EvaluatorIdentity(),
            hybrid: hybridEvaluatorIdentity("other-model", RRF_K),
          },
        }),
      });
      expect(staleEvaluator.exitCode).toBe(1);
      expect(staleEvaluator.stderr).toContain("evaluatorDigests.hybrid: saved=");
      expect(readFileSync(baselinePath, "utf8")).toBe(existingText);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects missing, malformed, legacy, and invalid saved candidates without writing", async () => {
    const root = mkdtempSync(join(tmpdir(), "do-sift-retrieval-apply-reject-"));
    try {
      mkdirSync(join(root, "evals", "datasets"), { recursive: true });
      mkdirSync(join(root, "evals", "baselines"), { recursive: true });
      const dataset = makeDataset();
      const datasetPath = join(root, "evals", "datasets", "retrieval.json");
      writeFileSync(datasetPath, JSON.stringify(dataset));
      const existing = buildBaselineWith(
        dataset,
        [measure("q-a"), measure("q-b")],
        [measure("q-a"), measure("q-b")],
      );
      const existingText = `${JSON.stringify(existing, null, 2)}\n`;
      const baselinePath = join(root, "evals", "baselines", "retrieval-baseline.json");
      writeFileSync(baselinePath, existingText);
      const mustNotMeasure = async (): Promise<never> => {
        throw new Error("measurement must not run for a rejected candidate");
      };

      const missing = await runRetrievalBaselineApply(root, "missing.json", {
        apply: true,
        measure: mustNotMeasure,
      });
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr).toContain("candidate file missing");
      expect(readFileSync(baselinePath, "utf8")).toBe(existingText);

      writeFileSync(join(root, "malformed.json"), "{not json");
      const malformed = await runRetrievalBaselineApply(root, "malformed.json", {
        apply: true,
        measure: mustNotMeasure,
      });
      expect(malformed.exitCode).toBe(1);
      expect(malformed.stderr).toContain("candidate is not valid JSON");
      expect(readFileSync(baselinePath, "utf8")).toBe(existingText);

      writeFileSync(
        join(root, "legacy.json"),
        JSON.stringify({
          schemaVersion: 1,
          baselineVersion: 2,
          dataset: "retrieval.json",
          datasetVersion: 1,
          metrics: {
            bm25: { meanRecallAtK: 1, meanMRR: 1, meanHitRate: 1 },
            hybrid: { meanRecallAtK: 1, meanMRR: 1, meanHitRate: 1 },
          },
        }),
      );
      const legacy = await runRetrievalBaselineApply(root, "legacy.json", {
        apply: true,
        measure: mustNotMeasure,
      });
      expect(legacy.exitCode).toBe(1);
      expect(legacy.stderr).toContain("saved candidate is a legacy baseline");
      expect(readFileSync(baselinePath, "utf8")).toBe(existingText);

      const invalid = {
        ...existing,
        metrics: {
          ...existing.metrics,
          bm25: { meanRecallAtK: 0, meanMRR: 0, meanHitRate: 0 },
        },
      };
      writeFileSync(join(root, "invalid.json"), JSON.stringify(invalid));
      const invalidResult = await runRetrievalBaselineApply(root, "invalid.json", {
        apply: true,
        measure: mustNotMeasure,
      });
      expect(invalidResult.exitCode).toBe(1);
      expect(invalidResult.stderr).toContain("saved candidate is an invalid baseline");
      expect(invalidResult.stderr).toContain("does not reproduce");
      expect(readFileSync(baselinePath, "utf8")).toBe(existingText);

      const validCandidate = await runRetrievalBaselineCandidate(root, {
        measure: async () => ({
          bm25: [measure("q-a"), measure("q-b")],
          hybrid: [measure("q-a"), measure("q-b")],
          evaluator: {
            bm25: bm25EvaluatorIdentity(),
            hybrid: hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K),
          },
        }),
        recordedAtUtc: "2026-12-25T12:00:00.000Z",
      });
      writeFileSync(join(root, "valid.json"), validCandidate.stdout);
      rmSync(datasetPath);
      const datasetMissing = await runRetrievalBaselineApply(root, "valid.json", {
        apply: true,
        measure: mustNotMeasure,
      });
      expect(datasetMissing.exitCode).toBe(1);
      expect(datasetMissing.stderr).toContain("dataset missing");
      expect(readFileSync(baselinePath, "utf8")).toBe(existingText);
      expect(readdirSync(join(root, "evals", "baselines"))).toEqual(["retrieval-baseline.json"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
