/**
 * Per-query retrieval measurement and regression comparison (issue #287).
 *
 * Aggregate means alone can hide an exchange of a hit for a miss. Every query
 * keeps hit, recall@k, reciprocal rank, and ranked evidence IDs per path;
 * required query losses/regressions fail even when another query recovers, and
 * any primary query fails individually when it loses a hit or rank even when
 * it is not required. Paraphrase variants are grouped under their source query
 * and reported separately so they cannot inflate the primary sample count.
 * Primary-only aggregate floors are checked too, so a paraphrase gain cannot
 * mask a loss on a primary query. Paraphrase-only aggregate floors fail when a
 * primary gain hides a loss on the paraphrase variants.
 */
import { compareIds, type RetrievalDataset, type RetrievalPath } from "./dataset.js";

const EPSILON = 1e-9;

export interface RetrievalMetrics {
  meanRecallAtK: number;
  meanMRR: number;
  meanHitRate: number;
}

export interface QueryMeasurement {
  queryId: string;
  k: number;
  required: boolean;
  paraphraseOf?: string;
  hit: boolean;
  recallAtK: number;
  reciprocalRank: number;
  rankedEvidenceIds: string[];
  unmappedHits: number;
}

export interface RetrievalCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export type TransitionKind =
  "lost-hit" | "gained-hit" | "improved" | "regressed" | "unchanged-hit" | "unchanged-failure";

export interface QueryTransition {
  queryId: string;
  required: boolean;
  paraphraseOf?: string;
  kind: TransitionKind;
  baseline: QueryMeasurement;
  actual: QueryMeasurement;
  hitLost: boolean;
  recallDelta: number;
  reciprocalRankDelta: number;
}

export interface MissingPair {
  queryId: string;
  missing: "baseline" | "actual";
}

export interface RetrievalGroupReport {
  sourceQueryId: string;
  primary: QueryMeasurement | null;
  paraphraseVariants: QueryMeasurement[];
}

export interface GroupedRetrievalMetrics {
  primary: RetrievalMetrics | null;
  paraphrases: RetrievalMetrics | null;
  groups: RetrievalGroupReport[];
}

export interface PathEvaluation {
  path: RetrievalPath;
  metrics: RetrievalMetrics;
  floor: RetrievalMetrics;
  primaryMetrics: RetrievalMetrics | null;
  primaryFloor: RetrievalMetrics | null;
  paraphraseMetrics: RetrievalMetrics | null;
  paraphraseFloor: RetrievalMetrics | null;
  transitions: QueryTransition[];
  losses: QueryTransition[];
  improvements: QueryTransition[];
  unchangedFailures: QueryTransition[];
  missingPairs: MissingPair[];
  requiredFailures: QueryTransition[];
  primaryFailures: QueryTransition[];
  checks: RetrievalCheck[];
  passed: boolean;
}

/** Run one search path over every labeled query, retaining per-query evidence. */
export async function measureQueries(
  dataset: RetrievalDataset,
  passageToCorpusId: ReadonlyMap<string, string>,
  search: (question: string, k: number) => Promise<Array<{ passageId: string; excerpt: string }>>,
): Promise<QueryMeasurement[]> {
  const measurements: QueryMeasurement[] = [];
  for (const query of dataset.queries) {
    const hits = await search(query.question, query.k);
    const mappedHits = hits.map((hit) => passageToCorpusId.get(hit.passageId));
    const rankedEvidenceIds = mappedHits.filter((id): id is string => id !== undefined);
    const unmappedHits = mappedHits.filter((id) => id === undefined).length;
    const relevant = new Set(query.relevant);
    const found = new Set(rankedEvidenceIds.filter((id) => relevant.has(id))).size;
    const firstRank = mappedHits.findIndex((id) => id !== undefined && relevant.has(id));
    const measurement: QueryMeasurement = {
      queryId: query.id,
      k: query.k,
      required: query.required,
      hit: found > 0,
      recallAtK: query.relevant.length === 0 ? 0 : found / query.relevant.length,
      reciprocalRank: firstRank === -1 ? 0 : 1 / (firstRank + 1),
      rankedEvidenceIds,
      unmappedHits,
    };
    if (query.paraphraseOf !== undefined) measurement.paraphraseOf = query.paraphraseOf;
    measurements.push(measurement);
  }
  return measurements;
}

export function aggregateMetrics(results: readonly QueryMeasurement[]): RetrievalMetrics {
  if (results.length === 0) throw new Error("cannot aggregate empty retrieval results");
  let recallSum = 0;
  let mrrSum = 0;
  let hitCount = 0;
  for (const result of results) {
    recallSum += result.recallAtK;
    mrrSum += result.reciprocalRank;
    if (result.hit) hitCount += 1;
  }
  const n = results.length;
  return {
    meanRecallAtK: recallSum / n,
    meanMRR: mrrSum / n,
    meanHitRate: hitCount / n,
  };
}

/** Primary metrics exclude paraphrase variants; variants report separately. */
export function summarizeGroups(
  dataset: RetrievalDataset,
  results: readonly QueryMeasurement[],
): GroupedRetrievalMetrics {
  const byId = new Map(results.map((result) => [result.queryId, result]));
  const groups: RetrievalGroupReport[] = dataset.queries
    .filter((query) => query.paraphraseOf === undefined)
    .sort((a, b) => compareIds(a.id, b.id))
    .map((source) => ({
      sourceQueryId: source.id,
      primary: byId.get(source.id) ?? null,
      paraphraseVariants: dataset.queries
        .filter((query) => query.paraphraseOf === source.id)
        .sort((a, b) => compareIds(a.id, b.id))
        .flatMap((query) => {
          const measured = byId.get(query.id);
          return measured === undefined ? [] : [measured];
        }),
    }));
  const primaries = groups.flatMap((group) => (group.primary === null ? [] : [group.primary]));
  const paraphrases = groups.flatMap((group) => group.paraphraseVariants);
  return {
    primary: primaries.length === 0 ? null : aggregateMetrics(primaries),
    paraphrases: paraphrases.length === 0 ? null : aggregateMetrics(paraphrases),
    groups,
  };
}

function indexMeasurements(results: readonly QueryMeasurement[]): {
  map: Map<string, QueryMeasurement>;
  duplicates: string[];
} {
  const map = new Map<string, QueryMeasurement>();
  const duplicates = new Set<string>();
  for (const result of results) {
    if (map.has(result.queryId)) duplicates.add(result.queryId);
    else map.set(result.queryId, result);
  }
  return { map, duplicates: [...duplicates].sort(compareIds) };
}

function classifyTransition(baseline: QueryMeasurement, actual: QueryMeasurement): TransitionKind {
  if (baseline.hit && !actual.hit) return "lost-hit";
  if (!baseline.hit && actual.hit) return "gained-hit";
  if (!baseline.hit && !actual.hit) return "unchanged-failure";
  const recallDropped = actual.recallAtK < baseline.recallAtK - EPSILON;
  const rankDropped = actual.reciprocalRank < baseline.reciprocalRank - EPSILON;
  if (recallDropped || rankDropped) return "regressed";
  const improved =
    actual.recallAtK > baseline.recallAtK + EPSILON ||
    actual.reciprocalRank > baseline.reciprocalRank + EPSILON;
  return improved ? "improved" : "unchanged-hit";
}

function metricsFloorCheck(
  name: string,
  actual: number,
  floor: number,
  label: string,
): RetrievalCheck {
  return {
    name,
    ok: actual >= floor - EPSILON,
    detail: `${actual} vs baseline ${floor}${label ? ` (${label})` : ""}`,
  };
}

function isPrimaryMeasurement(result: QueryMeasurement): boolean {
  return result.paraphraseOf === undefined;
}

function queryFailureCheck(
  path: RetrievalPath,
  label: "required" | "primary",
  failure: QueryTransition,
): RetrievalCheck {
  return {
    name: `${path}: ${label} query ${failure.queryId} keeps hit and rank`,
    ok: false,
    detail: `${failure.kind} (baseline hit=${failure.baseline.hit} recall=${failure.baseline.recallAtK} rr=${failure.baseline.reciprocalRank}; actual hit=${failure.actual.hit} recall=${failure.actual.recallAtK} rr=${failure.actual.reciprocalRank})`,
  };
}

/** Compare one path's per-query results against the reviewed baseline. */
export function evaluatePath(input: {
  path: RetrievalPath;
  baselineQueries: readonly QueryMeasurement[];
  actualQueries: readonly QueryMeasurement[];
  floor: RetrievalMetrics;
  requiredIds: ReadonlySet<string>;
}): PathEvaluation {
  const { path, baselineQueries, actualQueries, floor, requiredIds } = input;
  const baselineIndex = indexMeasurements(baselineQueries);
  const actualIndex = indexMeasurements(actualQueries);
  const allIds = [...new Set([...baselineIndex.map.keys(), ...actualIndex.map.keys()])].sort(
    compareIds,
  );
  const missingPairs: MissingPair[] = [];
  const transitions: QueryTransition[] = [];
  for (const queryId of allIds) {
    const baseline = baselineIndex.map.get(queryId);
    const actual = actualIndex.map.get(queryId);
    if (baseline === undefined) {
      missingPairs.push({ queryId, missing: "baseline" });
      continue;
    }
    if (actual === undefined) {
      missingPairs.push({ queryId, missing: "actual" });
      continue;
    }
    const kind = classifyTransition(baseline, actual);
    const transition: QueryTransition = {
      queryId,
      required: requiredIds.has(queryId) || baseline.required,
      kind,
      baseline,
      actual,
      hitLost: baseline.hit && !actual.hit,
      recallDelta: actual.recallAtK - baseline.recallAtK,
      reciprocalRankDelta: actual.reciprocalRank - baseline.reciprocalRank,
    };
    if (baseline.paraphraseOf !== undefined) transition.paraphraseOf = baseline.paraphraseOf;
    transitions.push(transition);
  }
  const losses = transitions.filter(
    (transition) => transition.kind === "lost-hit" || transition.kind === "regressed",
  );
  const improvements = transitions.filter(
    (transition) => transition.kind === "gained-hit" || transition.kind === "improved",
  );
  const unchangedFailures = transitions.filter(
    (transition) => transition.kind === "unchanged-failure",
  );
  const requiredFailures = transitions.filter(
    (transition) =>
      requiredIds.has(transition.queryId) &&
      (!transition.actual.hit || transition.kind === "regressed"),
  );
  const primaryFailures = transitions.filter(
    (transition) =>
      isPrimaryMeasurement(transition.baseline) &&
      (transition.kind === "lost-hit" || transition.kind === "regressed"),
  );
  const metrics =
    actualQueries.length === 0
      ? { meanRecallAtK: 0, meanMRR: 0, meanHitRate: 0 }
      : aggregateMetrics(actualQueries);
  // The baseline decides which query ids are primary, so a mislabeled actual
  // record cannot drop a primary query from the primary-only floor.
  const primaryIds = new Set(
    baselineQueries.filter(isPrimaryMeasurement).map((result) => result.queryId),
  );
  const baselinePrimary = baselineQueries.filter(isPrimaryMeasurement);
  const actualPrimary = actualQueries.filter((result) => primaryIds.has(result.queryId));
  const primaryFloor = baselinePrimary.length === 0 ? null : aggregateMetrics(baselinePrimary);
  const primaryMetrics = actualPrimary.length === 0 ? null : aggregateMetrics(actualPrimary);
  // The baseline likewise defines the paraphrase set, so a mislabeled actual
  // record cannot hide a paraphrase loss from the paraphrase-only floor.
  const baselineParaphrases = baselineQueries.filter((result) => !isPrimaryMeasurement(result));
  const paraphraseIds = new Set(baselineParaphrases.map((result) => result.queryId));
  const actualParaphrases = actualQueries.filter((result) => paraphraseIds.has(result.queryId));
  const paraphraseFloor =
    baselineParaphrases.length === 0 ? null : aggregateMetrics(baselineParaphrases);
  const paraphraseMetrics =
    actualParaphrases.length === 0 ? null : aggregateMetrics(actualParaphrases);
  const checks: RetrievalCheck[] = [];
  if (actualQueries.length === 0) {
    checks.push({
      name: `${path}: actual query results present`,
      ok: false,
      detail: "no query results were measured",
    });
  }
  for (const duplicate of baselineIndex.duplicates) {
    checks.push({
      name: `${path}: baseline query ids unique`,
      ok: false,
      detail: `duplicate query id ${duplicate}`,
    });
  }
  for (const duplicate of actualIndex.duplicates) {
    checks.push({
      name: `${path}: actual query ids unique`,
      ok: false,
      detail: `duplicate query id ${duplicate}`,
    });
  }
  checks.push(
    metricsFloorCheck(
      `${path}: meanRecallAtK ≥ baseline`,
      metrics.meanRecallAtK,
      floor.meanRecallAtK,
      "",
    ),
    metricsFloorCheck(`${path}: meanMRR ≥ baseline`, metrics.meanMRR, floor.meanMRR, ""),
    metricsFloorCheck(
      `${path}: meanHitRate ≥ baseline`,
      metrics.meanHitRate,
      floor.meanHitRate,
      "",
    ),
  );
  if (primaryFloor === null) {
    checks.push({
      name: `${path}: baseline primary query results present`,
      ok: false,
      detail: "no primary baseline queries",
    });
  } else if (primaryMetrics === null) {
    checks.push({
      name: `${path}: primary query results present`,
      ok: false,
      detail: "no primary query results were measured",
    });
  } else {
    checks.push(
      metricsFloorCheck(
        `${path}: primary meanRecallAtK ≥ baseline`,
        primaryMetrics.meanRecallAtK,
        primaryFloor.meanRecallAtK,
        "",
      ),
      metricsFloorCheck(
        `${path}: primary meanMRR ≥ baseline`,
        primaryMetrics.meanMRR,
        primaryFloor.meanMRR,
        "",
      ),
      metricsFloorCheck(
        `${path}: primary meanHitRate ≥ baseline`,
        primaryMetrics.meanHitRate,
        primaryFloor.meanHitRate,
        "",
      ),
    );
  }
  if (paraphraseFloor !== null) {
    if (paraphraseMetrics === null) {
      checks.push({
        name: `${path}: paraphrase query results present`,
        ok: false,
        detail: "no paraphrase query results were measured",
      });
    } else {
      checks.push(
        metricsFloorCheck(
          `${path}: paraphrase meanRecallAtK ≥ baseline`,
          paraphraseMetrics.meanRecallAtK,
          paraphraseFloor.meanRecallAtK,
          "",
        ),
        metricsFloorCheck(
          `${path}: paraphrase meanMRR ≥ baseline`,
          paraphraseMetrics.meanMRR,
          paraphraseFloor.meanMRR,
          "",
        ),
        metricsFloorCheck(
          `${path}: paraphrase meanHitRate ≥ baseline`,
          paraphraseMetrics.meanHitRate,
          paraphraseFloor.meanHitRate,
          "",
        ),
      );
    }
  }
  for (const pair of missingPairs) {
    checks.push({
      name: `${path}: query ${pair.queryId} present in baseline and actual`,
      ok: false,
      detail: `missing from ${pair.missing}`,
    });
  }
  for (const failure of requiredFailures) {
    checks.push(queryFailureCheck(path, "required", failure));
  }
  for (const failure of primaryFailures) {
    checks.push(queryFailureCheck(path, "primary", failure));
  }
  return {
    path,
    metrics,
    floor,
    primaryMetrics,
    primaryFloor,
    paraphraseMetrics,
    paraphraseFloor,
    transitions,
    losses,
    improvements,
    unchangedFailures,
    missingPairs,
    requiredFailures,
    primaryFailures,
    checks,
    passed: checks.every((check) => check.ok),
  };
}
