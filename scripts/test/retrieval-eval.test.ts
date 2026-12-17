import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EMBEDDING_MODEL_ID, RRF_K } from "@do-sift/storage";
import { describe, expect, it } from "vitest";
import {
  buildCandidateBaseline,
  identityMismatches,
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

describe("retrieval dataset identity", () => {
  it("validates stable unique IDs, labels, k, and paraphrase groups", () => {
    const dataset = makeDataset();
    expect(validateRetrievalDataset(dataset)).toEqual([]);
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
    expect(candidate.baselineVersion).toBe(3);
    expect(candidate.queries.bm25.map((entry) => entry.queryId)).toEqual(["q-a", "q-b"]);
    expect(candidate.queries.bm25[0]?.rankedEvidenceIds).toEqual(["p1"]);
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
    expect(evaluation.losses.map((t) => t.queryId)).toEqual(["q-a", "q-paraphrase"]);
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
  it("counts distinct relevant IDs for recall when hits repeat an excerpt", async () => {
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
    const excerptToCorpusId = new Map([
      ["alpha", "p1"],
      ["beta", "p2"],
    ]);
    const results = await measureQueries(dataset, excerptToCorpusId, async () => [
      { passageId: "d1", excerpt: "alpha" },
      { passageId: "d2", excerpt: "alpha" },
    ]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      queryId: "q-duplicate",
      hit: true,
      recallAtK: 0.5,
      reciprocalRank: 1,
      rankedEvidenceIds: ["p1", "p1"],
    });
  });

  it("keeps the original rank when an earlier hit excerpt is unmapped", async () => {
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
    const excerptToCorpusId = new Map([["alpha", "p1"]]);
    const results = await measureQueries(dataset, excerptToCorpusId, async () => [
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
