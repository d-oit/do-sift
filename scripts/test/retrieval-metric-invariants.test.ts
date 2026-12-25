import { describe, expect, it } from "vitest";
import {
  aggregateMetrics,
  evaluatePath,
  measureQueries,
  summarizeGroups,
  type QueryMeasurement,
  type RetrievalMetrics,
  type TransitionKind,
} from "../retrieval/compare.js";
import type { RetrievalDataset, RetrievalQuery } from "../retrieval/dataset.js";

const RELEVANT = ["p1", "p2"];
const HIT_TOKENS = ["d1", "d2", "d3", "d4"] as const;
const PASSAGE_TO_CORPUS_ID = new Map<string, string>([
  ["d1", "p1"],
  ["d2", "p2"],
  ["d3", "p3"],
]);

function makeQuery(
  overrides: Partial<RetrievalQuery> & Pick<RetrievalQuery, "id" | "name" | "question">,
): RetrievalQuery {
  const query: RetrievalQuery = {
    id: overrides.id,
    name: overrides.name,
    question: overrides.question,
    relevant: overrides.relevant ?? RELEVANT,
    k: overrides.k ?? 3,
    required: overrides.required ?? false,
  };
  if (overrides.paraphraseOf !== undefined) query.paraphraseOf = overrides.paraphraseOf;
  return query;
}

function makeDataset(queries: RetrievalQuery[]): RetrievalDataset {
  return {
    schemaVersion: 2,
    revision: 2,
    description: "synthetic retrieval invariant fixture",
    corpus: [
      { id: "p1", text: "alpha retrieval text" },
      { id: "p2", text: "beta retrieval text" },
      { id: "p3", text: "gamma retrieval text" },
    ],
    queries,
  };
}

function measurement(queryId: string, overrides: Partial<QueryMeasurement> = {}): QueryMeasurement {
  const result: QueryMeasurement = {
    queryId,
    k: 2,
    required: false,
    hit: true,
    recallAtK: 1,
    reciprocalRank: 1,
    rankedEvidenceIds: ["p1"],
    unmappedHits: 0,
    ...overrides,
  };
  return result;
}

async function measureSequences(
  sequences: readonly (readonly string[])[],
  relevant: string[] = RELEVANT,
): Promise<QueryMeasurement[]> {
  const queries = sequences.map((hits, index) =>
    makeQuery({
      id: `q-${String(index).padStart(3, "0")}`,
      name: `sequence ${index}`,
      question: `sequence ${index}`,
      relevant,
      k: Math.max(1, hits.length),
    }),
  );
  const hitsByQuestion = new Map(
    queries.map((query, index) => [query.question, sequences[index] ?? []]),
  );
  return measureQueries(makeDataset(queries), PASSAGE_TO_CORPUS_ID, async (question) =>
    (hitsByQuestion.get(question) ?? []).map((passageId) => ({
      passageId,
      excerpt: passageId,
    })),
  );
}

function allSequences(maxLength: number): string[][] {
  let frontier: string[][] = [[]];
  const sequences: string[][] = [];
  for (let length = 0; length <= maxLength; length += 1) {
    sequences.push(...frontier);
    if (length === maxLength) break;
    frontier = frontier.flatMap((prefix) => HIT_TOKENS.map((token) => [...prefix, token]));
  }
  return sequences;
}

function metricValue(result: QueryMeasurement, key: keyof RetrievalMetrics): number {
  if (key === "meanRecallAtK") return result.recallAtK;
  if (key === "meanMRR") return result.reciprocalRank;
  return result.hit ? 1 : 0;
}

describe("retrieval metric invariants", () => {
  it("holds recall and rank bounds, hit equivalence, and rank positions for every short hit sequence", async () => {
    const sequences = allSequences(3);
    expect(sequences).toHaveLength(85);
    const results = await measureSequences(sequences);
    expect(results).toHaveLength(sequences.length);
    for (const [index, sequence] of sequences.entries()) {
      const result = results[index];
      expect(result).toBeDefined();
      if (result === undefined) continue;
      const mapped = sequence.map((passageId) => PASSAGE_TO_CORPUS_ID.get(passageId));
      const ranked = mapped.filter((id): id is string => id !== undefined);
      const relevant = new Set(RELEVANT);
      const found = new Set(ranked.filter((id) => relevant.has(id))).size;
      const firstRank = mapped.findIndex((id) => id !== undefined && relevant.has(id));

      expect(Number.isFinite(result.recallAtK)).toBe(true);
      expect(Number.isFinite(result.reciprocalRank)).toBe(true);
      expect(result.recallAtK).toBeGreaterThanOrEqual(0);
      expect(result.recallAtK).toBeLessThanOrEqual(1);
      expect(result.reciprocalRank).toBeGreaterThanOrEqual(0);
      expect(result.reciprocalRank).toBeLessThanOrEqual(1);
      expect(result.recallAtK).toBe(found / RELEVANT.length);
      expect(result.reciprocalRank).toBe(firstRank === -1 ? 0 : 1 / (firstRank + 1));
      expect(result.hit).toBe(found > 0);
      expect(result.hit).toBe(result.recallAtK > 0);
      expect(result.hit).toBe(result.reciprocalRank > 0);
      expect(result.rankedEvidenceIds).toEqual(ranked);
      expect(result.unmappedHits).toBe(sequence.length - ranked.length);
      if (result.hit) {
        expect(result.reciprocalRank).toBeGreaterThanOrEqual(1 / result.k);
        expect(1 / result.reciprocalRank - 1).toBeCloseTo(firstRank, 12);
      }
    }
  });

  it("keeps recall invariant to hit order and duplicates and reciprocal rank monotone in first-hit position", async () => {
    const permutations = [
      ["d3", "d4", "d1", "d2"],
      ["d1", "d2", "d3", "d4"],
      ["d4", "d1", "d2", "d3"],
      ["d3", "d4", "d2", "d1"],
    ];
    const permuted = await measureSequences(permutations);
    expect(permuted.map((result) => result.recallAtK)).toEqual([1, 1, 1, 1]);
    expect(permuted.map((result) => result.reciprocalRank)).toEqual([1 / 3, 1, 0.5, 1 / 3]);

    const duplicates = await measureSequences([
      ["d4", "d1", "d3"],
      ["d4", "d1", "d1", "d3"],
      ["d4", "d1", "d3", "d1"],
    ]);
    expect(duplicates.map((result) => result.recallAtK)).toEqual([0.5, 0.5, 0.5]);
    expect(duplicates.map((result) => result.reciprocalRank)).toEqual([0.5, 0.5, 0.5]);
    expect(duplicates.map((result) => result.unmappedHits)).toEqual([1, 1, 1]);

    const appended = await measureSequences([
      ["d1"],
      ["d1", "d3"],
      ["d1", "d4"],
      ["d1", "d3", "d4"],
    ]);
    expect(appended.map((result) => result.recallAtK)).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect(appended.map((result) => result.reciprocalRank)).toEqual([1, 1, 1, 1]);

    const bases = [[], ["d4"], ["d1"], ["d3", "d1"], ["d1", "d2"]];
    const before = await measureSequences(bases);
    const after = await measureSequences(bases.map((hits) => ["d4", ...hits]));
    for (const [index, baseResult] of before.entries()) {
      const shifted = after[index];
      expect(shifted).toBeDefined();
      if (shifted === undefined) continue;
      expect(shifted.recallAtK).toBe(baseResult.recallAtK);
      expect(shifted.hit).toBe(baseResult.hit);
      expect(shifted.reciprocalRank).toBe(
        baseResult.hit ? 1 / (1 / baseResult.reciprocalRank + 1) : 0,
      );
    }

    const oneRelevant = await measureSequences([["d1"]], ["p1"]);
    const twoRelevant = await measureSequences([["d1"]], ["p1", "p2"]);
    expect(oneRelevant[0]?.recallAtK).toBe(1);
    expect(twoRelevant[0]?.recallAtK).toBe(0.5);
  });

  it("aggregates means within bounds, independent of order and duplication", () => {
    const results = [
      measurement("q-a", { recallAtK: 1, reciprocalRank: 1 }),
      measurement("q-b", { recallAtK: 0.5, reciprocalRank: 0.5 }),
      measurement("q-c", { recallAtK: 0.25, reciprocalRank: 0.25 }),
      measurement("q-d", {
        hit: false,
        recallAtK: 0,
        reciprocalRank: 0,
        rankedEvidenceIds: [],
      }),
    ];
    const aggregate = aggregateMetrics(results);
    expect(aggregate).toEqual({ meanRecallAtK: 0.4375, meanMRR: 0.4375, meanHitRate: 0.75 });
    for (const result of results) {
      expect(aggregateMetrics([result])).toEqual({
        meanRecallAtK: result.recallAtK,
        meanMRR: result.reciprocalRank,
        meanHitRate: result.hit ? 1 : 0,
      });
    }
    for (const key of ["meanRecallAtK", "meanMRR", "meanHitRate"] as const) {
      const values = results.map((result) => metricValue(result, key));
      expect(aggregate[key]).toBeGreaterThanOrEqual(Math.min(...values));
      expect(aggregate[key]).toBeLessThanOrEqual(Math.max(...values));
      expect(aggregate[key]).toBeGreaterThanOrEqual(0);
      expect(aggregate[key]).toBeLessThanOrEqual(1);
    }
    expect(aggregateMetrics([...results].reverse())).toEqual(aggregate);
    expect(aggregateMetrics([...results, ...results])).toEqual(aggregate);

    const raised = results.map((result, index) =>
      index === 1 ? { ...result, recallAtK: 0.75, reciprocalRank: 0.75 } : result,
    );
    expect(aggregateMetrics(raised).meanRecallAtK).toBeGreaterThan(aggregate.meanRecallAtK);
    expect(aggregateMetrics(raised).meanMRR).toBeGreaterThan(aggregate.meanMRR);
    expect(() => aggregateMetrics([])).toThrow("cannot aggregate empty retrieval results");
  });

  it("keeps paraphrase variants out of the primary group means", () => {
    const dataset = makeDataset([
      makeQuery({ id: "q-a", name: "primary a", question: "a" }),
      makeQuery({ id: "q-b", name: "primary b", question: "b" }),
      makeQuery({ id: "q-a-1", name: "paraphrase a1", question: "a1", paraphraseOf: "q-a" }),
      makeQuery({ id: "q-b-1", name: "paraphrase b1", question: "b1", paraphraseOf: "q-b" }),
      makeQuery({ id: "q-b-2", name: "paraphrase b2", question: "b2", paraphraseOf: "q-b" }),
    ]);
    const primaries = [
      measurement("q-a", { recallAtK: 1, reciprocalRank: 1 }),
      measurement("q-b", { recallAtK: 0.5, reciprocalRank: 0.5 }),
    ];
    const paraphrases = [
      measurement("q-a-1", { recallAtK: 0.25, reciprocalRank: 0.25 }),
      measurement("q-b-1", {
        hit: false,
        recallAtK: 0,
        reciprocalRank: 0,
        rankedEvidenceIds: [],
      }),
      measurement("q-b-2", { recallAtK: 0.5, reciprocalRank: 1 }),
    ];
    const grouped = summarizeGroups(dataset, [...paraphrases, ...primaries].reverse());
    expect(grouped.primary).toEqual(aggregateMetrics(primaries));
    expect(grouped.paraphrases).toEqual(aggregateMetrics(paraphrases));
    expect(grouped.groups.map((group) => group.sourceQueryId)).toEqual(["q-a", "q-b"]);
    expect(
      grouped.groups.flatMap((group) => group.paraphraseVariants.map((variant) => variant.queryId)),
    ).toEqual(["q-a-1", "q-b-1", "q-b-2"]);

    const changedParaphrases = summarizeGroups(dataset, [
      ...primaries,
      measurement("q-a-1", {
        hit: false,
        recallAtK: 0,
        reciprocalRank: 0,
        rankedEvidenceIds: [],
      }),
      measurement("q-b-1"),
      measurement("q-b-2"),
    ]);
    expect(changedParaphrases.primary).toEqual(grouped.primary);
    expect(changedParaphrases.paraphrases).not.toEqual(grouped.paraphrases);
    expect(summarizeGroups(dataset, primaries).paraphrases).toBeNull();
    expect(summarizeGroups(dataset, paraphrases).primary).toBeNull();
  });

  it("classifies rank and recall changes symmetrically and tolerates only epsilon noise", () => {
    const miss: Partial<QueryMeasurement> = {
      hit: false,
      recallAtK: 0,
      reciprocalRank: 0,
      rankedEvidenceIds: [],
    };
    const pairs: Array<{
      id: string;
      baseline: Partial<QueryMeasurement>;
      actual: Partial<QueryMeasurement>;
      kind: TransitionKind;
    }> = [
      {
        id: "lost",
        baseline: { hit: true, recallAtK: 1, reciprocalRank: 1 },
        actual: miss,
        kind: "lost-hit",
      },
      {
        id: "gained",
        baseline: miss,
        actual: { hit: true, recallAtK: 0.5, reciprocalRank: 0.5 },
        kind: "gained-hit",
      },
      { id: "still-miss", baseline: miss, actual: miss, kind: "unchanged-failure" },
      {
        id: "recall-down",
        baseline: { recallAtK: 1, reciprocalRank: 1 },
        actual: { recallAtK: 0.5, reciprocalRank: 1 },
        kind: "regressed",
      },
      {
        id: "rank-down",
        baseline: { recallAtK: 0.5, reciprocalRank: 1 },
        actual: { recallAtK: 0.5, reciprocalRank: 0.5 },
        kind: "regressed",
      },
      {
        id: "recall-up",
        baseline: { recallAtK: 0.5, reciprocalRank: 1 },
        actual: { recallAtK: 1, reciprocalRank: 1 },
        kind: "improved",
      },
      {
        id: "rank-up",
        baseline: { recallAtK: 0.5, reciprocalRank: 0.5 },
        actual: { recallAtK: 0.5, reciprocalRank: 1 },
        kind: "improved",
      },
      {
        id: "same",
        baseline: { recallAtK: 0.5, reciprocalRank: 0.5 },
        actual: { recallAtK: 0.5, reciprocalRank: 0.5 },
        kind: "unchanged-hit",
      },
      {
        id: "noise-down",
        baseline: { recallAtK: 0.5, reciprocalRank: 0.5 },
        actual: { recallAtK: 0.5, reciprocalRank: 0.5 - 5e-10 },
        kind: "unchanged-hit",
      },
      {
        id: "noise-up",
        baseline: { recallAtK: 0.5, reciprocalRank: 0.5 },
        actual: { recallAtK: 0.5 + 5e-10, reciprocalRank: 0.5 },
        kind: "unchanged-hit",
      },
      {
        id: "beyond-epsilon",
        baseline: { recallAtK: 0.5, reciprocalRank: 0.5 },
        actual: { recallAtK: 0.5, reciprocalRank: 0.5 - 2e-9 },
        kind: "regressed",
      },
    ];
    const baselineQueries = pairs.map((pair) => measurement(pair.id, pair.baseline));
    const actualQueries = pairs.map((pair) => measurement(pair.id, pair.actual));
    const evaluation = evaluatePath({
      path: "bm25",
      baselineQueries,
      actualQueries,
      floor: { meanRecallAtK: 0, meanMRR: 0, meanHitRate: 0 },
      requiredIds: new Set(pairs.map((pair) => pair.id)),
    });
    const expectedKinds = new Map(pairs.map((pair) => [pair.id, pair.kind]));
    expect(evaluation.transitions).toHaveLength(pairs.length);
    for (const transition of evaluation.transitions) {
      expect(transition.kind).toBe(expectedKinds.get(transition.queryId));
      expect(transition.recallDelta).toBe(
        transition.actual.recallAtK - transition.baseline.recallAtK,
      );
      expect(transition.reciprocalRankDelta).toBe(
        transition.actual.reciprocalRank - transition.baseline.reciprocalRank,
      );
      expect(transition.hitLost).toBe(transition.baseline.hit && !transition.actual.hit);
      const isLoss = transition.kind === "lost-hit" || transition.kind === "regressed";
      const isImprovement = transition.kind === "gained-hit" || transition.kind === "improved";
      expect(evaluation.losses.includes(transition)).toBe(isLoss);
      expect(evaluation.improvements.includes(transition)).toBe(isImprovement);
      expect(evaluation.unchangedFailures.includes(transition)).toBe(
        transition.kind === "unchanged-failure",
      );
      expect(evaluation.requiredFailures.includes(transition)).toBe(
        !transition.actual.hit || transition.kind === "regressed",
      );
      expect(evaluation.primaryFailures.includes(transition)).toBe(
        transition.paraphraseOf === undefined && isLoss,
      );
    }
    expect(evaluation.passed).toBe(false);

    const swappedKinds: Record<TransitionKind, TransitionKind> = {
      "lost-hit": "gained-hit",
      "gained-hit": "lost-hit",
      improved: "regressed",
      regressed: "improved",
      "unchanged-hit": "unchanged-hit",
      "unchanged-failure": "unchanged-failure",
    };
    const swapped = evaluatePath({
      path: "hybrid",
      baselineQueries: actualQueries,
      actualQueries: baselineQueries,
      floor: { meanRecallAtK: 0, meanMRR: 0, meanHitRate: 0 },
      requiredIds: new Set(),
    });
    const originalById = new Map(
      evaluation.transitions.map((transition) => [transition.queryId, transition]),
    );
    for (const transition of swapped.transitions) {
      const original = originalById.get(transition.queryId);
      expect(original).toBeDefined();
      if (original === undefined) continue;
      expect(transition.kind).toBe(swappedKinds[original.kind]);
      expect(transition.recallDelta).toBeCloseTo(-original.recallDelta, 12);
      expect(transition.reciprocalRankDelta).toBeCloseTo(-original.reciprocalRankDelta, 12);
    }
  });

  it("enforces each aggregate floor and refuses empty actual results", () => {
    const actual = [
      measurement("q-a", { recallAtK: 0.75, reciprocalRank: 0.5 }),
      measurement("q-b", { recallAtK: 0.5, reciprocalRank: 0.25 }),
    ];
    const metrics = aggregateMetrics(actual);
    const base = {
      path: "bm25" as const,
      baselineQueries: actual,
      actualQueries: actual,
      requiredIds: new Set<string>(),
    };
    const atFloor = evaluatePath({ ...base, floor: metrics });
    expect(atFloor.metrics).toEqual(metrics);
    expect(atFloor.passed).toBe(true);
    expect(atFloor.checks.every((check) => check.ok)).toBe(true);

    const floors: Array<{ key: keyof RetrievalMetrics; name: string }> = [
      { key: "meanRecallAtK", name: "bm25: meanRecallAtK ≥ baseline" },
      { key: "meanMRR", name: "bm25: meanMRR ≥ baseline" },
      { key: "meanHitRate", name: "bm25: meanHitRate ≥ baseline" },
    ];
    for (const { key, name } of floors) {
      const below = evaluatePath({ ...base, floor: { ...metrics, [key]: metrics[key] + 1e-6 } });
      expect(below.passed).toBe(false);
      expect(below.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([name]);
      const withinNoise = evaluatePath({
        ...base,
        floor: { ...metrics, [key]: metrics[key] + 1e-10 },
      });
      expect(withinNoise.passed).toBe(true);
    }

    const empty = evaluatePath({
      path: "hybrid",
      baselineQueries: actual,
      actualQueries: [],
      floor: metrics,
      requiredIds: new Set(["q-a", "q-b"]),
    });
    expect(empty.metrics).toEqual({ meanRecallAtK: 0, meanMRR: 0, meanHitRate: 0 });
    expect(empty.passed).toBe(false);
    expect(empty.checks.map((check) => check.name)).toContain(
      "hybrid: actual query results present",
    );
  });

  it("keeps primary-only aggregate floors independent of paraphrase gains", () => {
    const miss: Partial<QueryMeasurement> = {
      hit: false,
      recallAtK: 0,
      reciprocalRank: 0,
      rankedEvidenceIds: [],
    };
    const baselineQueries = [
      measurement("q-a", { recallAtK: 1, reciprocalRank: 1 }),
      measurement("q-b", { recallAtK: 0.5, reciprocalRank: 0.5 }),
      measurement("q-a-1", { ...miss, paraphraseOf: "q-a" }),
    ];
    const primaries = baselineQueries.slice(0, 2);
    const primaryFloor = aggregateMetrics(primaries);
    const allFloor = aggregateMetrics(baselineQueries);
    const base = {
      path: "bm25" as const,
      baselineQueries,
      floor: allFloor,
      requiredIds: new Set<string>(),
    };
    const atBaseline = evaluatePath({ ...base, actualQueries: baselineQueries });
    expect(atBaseline.metrics).toEqual(allFloor);
    expect(atBaseline.primaryFloor).toEqual(primaryFloor);
    expect(atBaseline.primaryMetrics).toEqual(primaryFloor);
    expect(atBaseline.primaryFailures).toEqual([]);
    expect(atBaseline.passed).toBe(true);

    const paraphraseGain = measurement("q-a-1", {
      recallAtK: 1,
      reciprocalRank: 1,
      paraphraseOf: "q-a",
    });
    const primaryRecallLoss = [
      measurement("q-a", { recallAtK: 0.5, reciprocalRank: 1 }),
      measurement("q-b", { recallAtK: 0.5, reciprocalRank: 0.5 }),
      paraphraseGain,
    ];
    const allAfterLoss = aggregateMetrics(primaryRecallLoss);
    expect(allAfterLoss.meanRecallAtK).toBeGreaterThanOrEqual(allFloor.meanRecallAtK);
    expect(allAfterLoss.meanMRR).toBeGreaterThanOrEqual(allFloor.meanMRR);
    expect(allAfterLoss.meanHitRate).toBeGreaterThanOrEqual(allFloor.meanHitRate);
    const maskedRecall = evaluatePath({ ...base, actualQueries: primaryRecallLoss });
    expect(maskedRecall.metrics).toEqual(allAfterLoss);
    expect(maskedRecall.primaryMetrics).toEqual(
      aggregateMetrics(primaryRecallLoss.filter((result) => result.paraphraseOf === undefined)),
    );
    expect(maskedRecall.primaryMetrics?.meanRecallAtK).toBeLessThan(
      primaryFloor.meanRecallAtK - 1e-9,
    );
    expect(maskedRecall.passed).toBe(false);
    expect(maskedRecall.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
      "bm25: primary meanRecallAtK ≥ baseline",
      "bm25: primary query q-a keeps hit and rank",
    ]);

    const primaryRankLoss = [
      measurement("q-a", { recallAtK: 1, reciprocalRank: 0.5 }),
      measurement("q-b", { recallAtK: 0.5, reciprocalRank: 0.5 }),
      paraphraseGain,
    ];
    expect(aggregateMetrics(primaryRankLoss).meanMRR).toBeGreaterThanOrEqual(allFloor.meanMRR);
    const maskedRank = evaluatePath({ ...base, actualQueries: primaryRankLoss });
    expect(maskedRank.passed).toBe(false);
    expect(maskedRank.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
      "bm25: primary meanMRR ≥ baseline",
      "bm25: primary query q-a keeps hit and rank",
    ]);

    const primaryMiss = [
      measurement("q-a", miss),
      measurement("q-b", { recallAtK: 0.5, reciprocalRank: 0.5 }),
      paraphraseGain,
    ];
    expect(aggregateMetrics(primaryMiss)).toEqual(allFloor);
    const maskedMiss = evaluatePath({ ...base, actualQueries: primaryMiss });
    expect(maskedMiss.passed).toBe(false);
    expect(maskedMiss.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
      "bm25: primary meanRecallAtK ≥ baseline",
      "bm25: primary meanMRR ≥ baseline",
      "bm25: primary meanHitRate ≥ baseline",
      "bm25: primary query q-a keeps hit and rank",
    ]);

    const changedParaphrase = evaluatePath({
      ...base,
      actualQueries: [
        ...primaries,
        measurement("q-a-1", { recallAtK: 0.25, reciprocalRank: 0.25, paraphraseOf: "q-a" }),
      ],
    });
    expect(changedParaphrase.primaryMetrics).toEqual(atBaseline.primaryMetrics);
    expect(changedParaphrase.primaryFloor).toEqual(atBaseline.primaryFloor);
    expect(changedParaphrase.primaryFailures).toEqual([]);
    expect(changedParaphrase.checks.every((check) => check.ok)).toBe(true);
    expect(
      changedParaphrase.checks
        .filter((check) => check.name.includes("primary mean"))
        .every((check) => check.ok),
    ).toBe(true);

    const withinNoise = evaluatePath({
      ...base,
      actualQueries: [
        measurement("q-a", { recallAtK: 1 - 1e-11, reciprocalRank: 1 }),
        ...baselineQueries.slice(1),
      ],
    });
    expect(withinNoise.passed).toBe(true);
    const beyondNoise = evaluatePath({
      ...base,
      actualQueries: [
        measurement("q-a", { recallAtK: 1 - 4e-9, reciprocalRank: 1 }),
        measurement("q-b", { recallAtK: 0.5, reciprocalRank: 0.5 }),
        paraphraseGain,
      ],
    });
    expect(beyondNoise.passed).toBe(false);
    expect(beyondNoise.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
      "bm25: primary meanRecallAtK ≥ baseline",
      "bm25: primary query q-a keeps hit and rank",
    ]);

    const paraphraseOnlyActual = evaluatePath({ ...base, actualQueries: [paraphraseGain] });
    expect(paraphraseOnlyActual.primaryMetrics).toBeNull();
    expect(paraphraseOnlyActual.passed).toBe(false);
    expect(paraphraseOnlyActual.checks.map((check) => check.name)).toContain(
      "bm25: primary query results present",
    );

    const noPrimaryBaseline = evaluatePath({
      path: "hybrid",
      baselineQueries: [measurement("q-a-1", { ...miss, paraphraseOf: "q-a" })],
      actualQueries: [measurement("q-a-1", { ...miss, paraphraseOf: "q-a" })],
      floor: { meanRecallAtK: 0, meanMRR: 0, meanHitRate: 0 },
      requiredIds: new Set<string>(),
    });
    expect(noPrimaryBaseline.primaryFloor).toBeNull();
    expect(noPrimaryBaseline.primaryMetrics).toBeNull();
    expect(noPrimaryBaseline.passed).toBe(false);
    expect(noPrimaryBaseline.checks.map((check) => check.name)).toContain(
      "hybrid: baseline primary query results present",
    );
  });

  it("fails a non-required primary hit or rank loss even when every aggregate floor holds", () => {
    const miss: Partial<QueryMeasurement> = {
      hit: false,
      recallAtK: 0,
      reciprocalRank: 0,
      rankedEvidenceIds: [],
    };
    const baselineQueries = [
      measurement("q-a", { required: false, recallAtK: 0.5, reciprocalRank: 0.5 }),
      measurement("q-b", { required: false, recallAtK: 0.5, reciprocalRank: 0.5 }),
      measurement("q-c", { required: false, ...miss }),
    ];
    const floor = aggregateMetrics(baselineQueries);
    const base = {
      path: "bm25" as const,
      baselineQueries,
      floor,
      requiredIds: new Set<string>(),
    };
    const hitLoss = [
      measurement("q-a", { required: false, ...miss }),
      measurement("q-b", { required: false, recallAtK: 1, reciprocalRank: 1 }),
      measurement("q-c", { required: false, recallAtK: 1, reciprocalRank: 1 }),
    ];
    const hitMetrics = aggregateMetrics(hitLoss);
    expect(hitMetrics.meanRecallAtK).toBeGreaterThanOrEqual(floor.meanRecallAtK);
    expect(hitMetrics.meanMRR).toBeGreaterThanOrEqual(floor.meanMRR);
    expect(hitMetrics.meanHitRate).toBeGreaterThanOrEqual(floor.meanHitRate);
    const hitEvaluation = evaluatePath({ ...base, actualQueries: hitLoss });
    expect(hitEvaluation.primaryFailures.map((transition) => transition.queryId)).toEqual(["q-a"]);
    expect(hitEvaluation.requiredFailures).toEqual([]);
    expect(hitEvaluation.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
      "bm25: primary query q-a keeps hit and rank",
    ]);
    expect(hitEvaluation.passed).toBe(false);

    const rankLoss = [
      measurement("q-a", { required: false, recallAtK: 0.5, reciprocalRank: 0.25 }),
      measurement("q-b", { required: false, recallAtK: 1, reciprocalRank: 1 }),
      measurement("q-c", { required: false, recallAtK: 1, reciprocalRank: 1 }),
    ];
    const rankMetrics = aggregateMetrics(rankLoss);
    expect(rankMetrics.meanRecallAtK).toBeGreaterThanOrEqual(floor.meanRecallAtK);
    expect(rankMetrics.meanMRR).toBeGreaterThanOrEqual(floor.meanMRR);
    expect(rankMetrics.meanHitRate).toBeGreaterThanOrEqual(floor.meanHitRate);
    const rankEvaluation = evaluatePath({ ...base, actualQueries: rankLoss });
    expect(rankEvaluation.primaryFailures.map((transition) => transition.queryId)).toEqual(["q-a"]);
    expect(rankEvaluation.requiredFailures).toEqual([]);
    expect(rankEvaluation.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
      "bm25: primary query q-a keeps hit and rank",
    ]);
    expect(rankEvaluation.passed).toBe(false);
  });

  it("keeps paraphrase-only aggregate floors independent of primary gains", () => {
    const miss: Partial<QueryMeasurement> = {
      hit: false,
      recallAtK: 0,
      reciprocalRank: 0,
      rankedEvidenceIds: [],
    };
    const baselineQueries = [
      measurement("q-a", { recallAtK: 0.5, reciprocalRank: 0.5 }),
      measurement("q-b", { recallAtK: 0.5, reciprocalRank: 0.5 }),
      measurement("q-c", { ...miss }),
      measurement("q-d", { ...miss }),
      measurement("q-a-1", { paraphraseOf: "q-a", recallAtK: 1, reciprocalRank: 1 }),
      measurement("q-b-1", { paraphraseOf: "q-b", recallAtK: 1, reciprocalRank: 1 }),
    ];
    const primaries = baselineQueries.filter((result) => result.paraphraseOf === undefined);
    const paraphrases = baselineQueries.filter((result) => result.paraphraseOf !== undefined);
    const primaryFloor = aggregateMetrics(primaries);
    const paraphraseFloor = aggregateMetrics(paraphrases);
    const allFloor = aggregateMetrics(baselineQueries);
    expect(primaryFloor).toEqual({ meanRecallAtK: 0.25, meanMRR: 0.25, meanHitRate: 0.5 });
    expect(paraphraseFloor).toEqual({ meanRecallAtK: 1, meanMRR: 1, meanHitRate: 1 });
    expect(allFloor).toEqual({ meanRecallAtK: 0.5, meanMRR: 0.5, meanHitRate: 2 / 3 });
    const base = {
      path: "bm25" as const,
      baselineQueries,
      floor: allFloor,
      requiredIds: new Set<string>(),
    };
    const atBaseline = evaluatePath({ ...base, actualQueries: baselineQueries });
    expect(atBaseline.paraphraseFloor).toEqual(paraphraseFloor);
    expect(atBaseline.paraphraseMetrics).toEqual(paraphraseFloor);
    expect(atBaseline.checks.every((check) => check.ok)).toBe(true);

    const primaryGain = [
      measurement("q-a", { recallAtK: 1, reciprocalRank: 1 }),
      measurement("q-b", { recallAtK: 1, reciprocalRank: 1 }),
      measurement("q-c", { recallAtK: 1, reciprocalRank: 1 }),
      measurement("q-d", { recallAtK: 1, reciprocalRank: 1 }),
      measurement("q-a-1", { ...miss, paraphraseOf: "q-a" }),
      measurement("q-b-1", { ...miss, paraphraseOf: "q-b" }),
    ];
    const gainMetrics = aggregateMetrics(primaryGain);
    expect(gainMetrics.meanRecallAtK).toBeGreaterThanOrEqual(allFloor.meanRecallAtK);
    expect(gainMetrics.meanMRR).toBeGreaterThanOrEqual(allFloor.meanMRR);
    expect(gainMetrics.meanHitRate).toBeGreaterThanOrEqual(allFloor.meanHitRate);
    const maskedHitLoss = evaluatePath({ ...base, actualQueries: primaryGain });
    expect(maskedHitLoss.metrics).toEqual(gainMetrics);
    expect(maskedHitLoss.primaryMetrics).toEqual(
      aggregateMetrics(primaryGain.filter((result) => result.paraphraseOf === undefined)),
    );
    expect(maskedHitLoss.primaryMetrics?.meanRecallAtK).toBeGreaterThanOrEqual(
      primaryFloor.meanRecallAtK,
    );
    expect(maskedHitLoss.paraphraseMetrics).toEqual({
      meanRecallAtK: 0,
      meanMRR: 0,
      meanHitRate: 0,
    });
    expect(maskedHitLoss.passed).toBe(false);
    expect(maskedHitLoss.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
      "bm25: paraphrase meanRecallAtK ≥ baseline",
      "bm25: paraphrase meanMRR ≥ baseline",
      "bm25: paraphrase meanHitRate ≥ baseline",
    ]);

    const mislabeledActual = evaluatePath({
      ...base,
      actualQueries: [
        ...primaryGain.slice(0, 4),
        measurement("q-a-1", miss),
        measurement("q-b-1", miss),
      ],
    });
    expect(mislabeledActual.paraphraseMetrics).toEqual({
      meanRecallAtK: 0,
      meanMRR: 0,
      meanHitRate: 0,
    });
    expect(mislabeledActual.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual(
      [
        "bm25: paraphrase meanRecallAtK ≥ baseline",
        "bm25: paraphrase meanMRR ≥ baseline",
        "bm25: paraphrase meanHitRate ≥ baseline",
      ],
    );

    const paraphraseRankLoss = [
      measurement("q-a", { recallAtK: 1, reciprocalRank: 1 }),
      measurement("q-b", { recallAtK: 1, reciprocalRank: 1 }),
      measurement("q-c", { recallAtK: 1, reciprocalRank: 1 }),
      measurement("q-d", { recallAtK: 1, reciprocalRank: 1 }),
      measurement("q-a-1", { paraphraseOf: "q-a", recallAtK: 0.5, reciprocalRank: 0.5 }),
      measurement("q-b-1", { paraphraseOf: "q-b", recallAtK: 0.5, reciprocalRank: 0.5 }),
    ];
    const rankMetrics = aggregateMetrics(paraphraseRankLoss);
    expect(rankMetrics.meanRecallAtK).toBeGreaterThanOrEqual(allFloor.meanRecallAtK);
    expect(rankMetrics.meanMRR).toBeGreaterThanOrEqual(allFloor.meanMRR);
    expect(rankMetrics.meanHitRate).toBeGreaterThanOrEqual(allFloor.meanHitRate);
    const maskedRank = evaluatePath({ ...base, actualQueries: paraphraseRankLoss });
    expect(maskedRank.passed).toBe(false);
    expect(maskedRank.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
      "bm25: paraphrase meanRecallAtK ≥ baseline",
      "bm25: paraphrase meanMRR ≥ baseline",
    ]);

    const withinNoise = evaluatePath({
      ...base,
      actualQueries: [
        ...primaries,
        measurement("q-a-1", { paraphraseOf: "q-a", recallAtK: 1 - 1e-11, reciprocalRank: 1 }),
        measurement("q-b-1", { paraphraseOf: "q-b" }),
      ],
    });
    expect(withinNoise.passed).toBe(true);
    const beyondNoise = evaluatePath({
      ...base,
      actualQueries: [
        ...primaries,
        measurement("q-a-1", { paraphraseOf: "q-a", recallAtK: 1 - 4e-9, reciprocalRank: 1 }),
        measurement("q-b-1", { paraphraseOf: "q-b" }),
      ],
    });
    expect(beyondNoise.passed).toBe(false);
    expect(beyondNoise.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
      "bm25: paraphrase meanRecallAtK ≥ baseline",
    ]);

    const paraphraseBaseline = [measurement("q-a"), measurement("q-a-1", { paraphraseOf: "q-a" })];
    const missingActual = evaluatePath({
      path: "hybrid",
      baselineQueries: paraphraseBaseline,
      actualQueries: [measurement("q-a")],
      floor: aggregateMetrics(paraphraseBaseline),
      requiredIds: new Set<string>(),
    });
    expect(missingActual.paraphraseFloor).toEqual({ meanRecallAtK: 1, meanMRR: 1, meanHitRate: 1 });
    expect(missingActual.paraphraseMetrics).toBeNull();
    expect(missingActual.passed).toBe(false);
    expect(missingActual.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
      "hybrid: paraphrase query results present",
      "hybrid: query q-a-1 present in baseline and actual",
    ]);

    const noParaphraseBaseline = evaluatePath({
      path: "hybrid",
      baselineQueries: [measurement("q-a")],
      actualQueries: [measurement("q-a")],
      floor: { meanRecallAtK: 1, meanMRR: 1, meanHitRate: 1 },
      requiredIds: new Set<string>(),
    });
    expect(noParaphraseBaseline.paraphraseFloor).toBeNull();
    expect(noParaphraseBaseline.paraphraseMetrics).toBeNull();
    expect(noParaphraseBaseline.passed).toBe(true);
    expect(noParaphraseBaseline.checks.some((check) => check.name.includes("paraphrase"))).toBe(
      false,
    );
  });
});
