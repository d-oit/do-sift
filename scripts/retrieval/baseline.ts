/**
 * Versioned retrieval baseline contract and reviewed candidate builder
 * (issue #287). The candidate builder is pure: it returns the JSON object
 * but never writes a baseline file. CI verification only reads the reviewed
 * baseline and fails closed on legacy or mismatched data.
 */
import { aggregateMetrics, type QueryMeasurement, type RetrievalMetrics } from "./compare.js";
import {
  compareIds,
  datasetContentDigest,
  type RetrievalDataset,
  type RetrievalPath,
} from "./dataset.js";

export const RETRIEVAL_BASELINE_SCHEMA_VERSION = 2;
export const RETRIEVAL_BASELINE_VERSION = 4;

export const BASELINE_MIGRATION_PATH =
  "regenerate a reviewed candidate with `npm run eval:retrieval-baseline` from a trusted reference revision on the frozen dataset, review the aggregate metrics and per-query records, then replace evals/baselines/retrieval-baseline.json (the prior baseline stays in git history)";

export interface RetrievalBaseline {
  schemaVersion: 2;
  baselineVersion: number;
  dataset: string;
  datasetSchemaVersion: number;
  datasetRevision: number;
  datasetDigest: string;
  evaluatorDigests: { bm25: string; hybrid: string };
  recordedAtUtc: string;
  retrieval: string;
  note: string;
  metrics: { bm25: RetrievalMetrics; hybrid: RetrievalMetrics };
  queries: { bm25: QueryMeasurement[]; hybrid: QueryMeasurement[] };
}

export type BaselineValidation =
  | { ok: true; baseline: RetrievalBaseline }
  | { ok: false; kind: "legacy" | "invalid"; errors: string[]; migrationPath: string };

const METRIC_EPSILON = 1e-9;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

function isDigest(value: unknown): value is string {
  return typeof value === "string" && DIGEST_PATTERN.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isMetricBlock(value: unknown): value is RetrievalMetrics {
  return (
    isRecord(value) &&
    isFiniteNumber(value.meanRecallAtK) &&
    isFiniteNumber(value.meanMRR) &&
    isFiniteNumber(value.meanHitRate)
  );
}

function validateMeasurement(value: unknown, label: string, errors: string[]): void {
  if (!isRecord(value)) {
    errors.push(`${label} is not an object`);
    return;
  }
  if (typeof value.queryId !== "string" || value.queryId.trim() === "") {
    errors.push(`${label}.queryId must be a non-empty string`);
  }
  if (!Number.isInteger(value.k) || (value.k as number) < 1) {
    errors.push(`${label}.k must be a positive integer`);
  }
  if (typeof value.required !== "boolean") errors.push(`${label}.required must be a boolean`);
  if (value.paraphraseOf !== undefined && typeof value.paraphraseOf !== "string") {
    errors.push(`${label}.paraphraseOf must be a string when present`);
  }
  if (typeof value.hit !== "boolean") errors.push(`${label}.hit must be a boolean`);
  if (!isFiniteNumber(value.recallAtK) || value.recallAtK < 0 || value.recallAtK > 1) {
    errors.push(`${label}.recallAtK must be a finite number in [0, 1]`);
  }
  if (
    !isFiniteNumber(value.reciprocalRank) ||
    value.reciprocalRank < 0 ||
    value.reciprocalRank > 1
  ) {
    errors.push(`${label}.reciprocalRank must be a finite number in [0, 1]`);
  }
  if (
    !Array.isArray(value.rankedEvidenceIds) ||
    value.rankedEvidenceIds.some((id) => typeof id !== "string")
  ) {
    errors.push(`${label}.rankedEvidenceIds must be an array of strings`);
  }
  if (!Number.isInteger(value.unmappedHits) || (value.unmappedHits as number) < 0) {
    errors.push(`${label}.unmappedHits must be a non-negative integer`);
  }
  if (
    typeof value.hit === "boolean" &&
    isFiniteNumber(value.reciprocalRank) &&
    value.hit !== value.reciprocalRank > 0
  ) {
    errors.push(`${label}.hit must agree with reciprocalRank > 0`);
  }
  if (
    typeof value.hit === "boolean" &&
    isFiniteNumber(value.recallAtK) &&
    !value.hit &&
    value.recallAtK !== 0
  ) {
    errors.push(`${label}.recallAtK must be 0 when hit is false`);
  }
}

function validatePathQueries(
  value: unknown,
  path: RetrievalPath,
  errors: string[],
): QueryMeasurement[] | null {
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(`queries.${path} must be a non-empty array`);
    return null;
  }
  const ids = new Set<string>();
  value.forEach((entry: unknown, index: number) => {
    const label = `queries.${path}[${index}]`;
    validateMeasurement(entry, label, errors);
    if (!isRecord(entry) || typeof entry.queryId !== "string") return;
    if (ids.has(entry.queryId))
      errors.push(`duplicate query id in queries.${path}: ${entry.queryId}`);
    else ids.add(entry.queryId);
  });
  return value as QueryMeasurement[];
}

function metricsEqual(left: RetrievalMetrics, right: RetrievalMetrics): boolean {
  return (
    Math.abs(left.meanRecallAtK - right.meanRecallAtK) <= METRIC_EPSILON &&
    Math.abs(left.meanMRR - right.meanMRR) <= METRIC_EPSILON &&
    Math.abs(left.meanHitRate - right.meanHitRate) <= METRIC_EPSILON
  );
}

function looksLegacy(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.schemaVersion === 1) return true;
  return (
    !("datasetDigest" in value) &&
    !("evaluatorDigests" in value) &&
    !("queries" in value) &&
    isRecord(value.metrics)
  );
}

/** Accept only the current versioned baseline with identity and per-query data. */
export function validateBaseline(value: unknown): BaselineValidation {
  if (looksLegacy(value)) {
    return {
      ok: false,
      kind: "legacy",
      errors: [
        "legacy baseline (schemaVersion 1 / v2 file) lacks dataset identity, evaluator identity, and per-query records",
      ],
      migrationPath: BASELINE_MIGRATION_PATH,
    };
  }
  const errors: string[] = [];
  if (!isRecord(value)) {
    return {
      ok: false,
      kind: "invalid",
      errors: ["baseline is not a JSON object"],
      migrationPath: BASELINE_MIGRATION_PATH,
    };
  }
  if (value.schemaVersion !== RETRIEVAL_BASELINE_SCHEMA_VERSION) {
    errors.push(
      `schemaVersion must be ${RETRIEVAL_BASELINE_SCHEMA_VERSION} (got ${String(value.schemaVersion)})`,
    );
  }
  if (!Number.isInteger(value.baselineVersion) || (value.baselineVersion as number) < 1) {
    errors.push("baselineVersion must be a positive integer");
  }
  if (value.dataset !== "retrieval.json") errors.push('dataset must be "retrieval.json"');
  if (!Number.isInteger(value.datasetSchemaVersion) || (value.datasetSchemaVersion as number) < 1) {
    errors.push("datasetSchemaVersion must be a positive integer");
  }
  if (!Number.isInteger(value.datasetRevision) || (value.datasetRevision as number) < 1) {
    errors.push("datasetRevision must be a positive integer");
  }
  if (typeof value.datasetDigest !== "string" || !DIGEST_PATTERN.test(value.datasetDigest)) {
    errors.push("datasetDigest must be a 64-character lowercase hex digest");
  }
  if (!isRecord(value.evaluatorDigests)) {
    errors.push("evaluatorDigests must be an object");
  } else {
    if (!isDigest(value.evaluatorDigests.bm25)) {
      errors.push("evaluatorDigests.bm25 must be a 64-character lowercase hex digest");
    }
    if (!isDigest(value.evaluatorDigests.hybrid)) {
      errors.push("evaluatorDigests.hybrid must be a 64-character lowercase hex digest");
    }
  }
  if (typeof value.recordedAtUtc !== "string" || value.recordedAtUtc.trim() === "") {
    errors.push("recordedAtUtc must be a non-empty string");
  }
  if (typeof value.retrieval !== "string" || value.retrieval.trim() === "") {
    errors.push("retrieval must be a non-empty string");
  }
  if (typeof value.note !== "string" || value.note.trim() === "") {
    errors.push("note must be a non-empty string");
  }
  const metricsRecord = isRecord(value.metrics) ? value.metrics : null;
  if (metricsRecord === null) {
    errors.push("metrics must be an object");
  } else {
    if (!isMetricBlock(metricsRecord.bm25)) errors.push("metrics.bm25 is malformed");
    if (!isMetricBlock(metricsRecord.hybrid)) errors.push("metrics.hybrid is malformed");
  }
  const queriesRecord = isRecord(value.queries) ? value.queries : null;
  if (queriesRecord === null) errors.push("queries must be an object with bm25 and hybrid arrays");
  const bm25Queries =
    queriesRecord === null ? null : validatePathQueries(queriesRecord.bm25, "bm25", errors);
  const hybridQueries =
    queriesRecord === null ? null : validatePathQueries(queriesRecord.hybrid, "hybrid", errors);

  if (bm25Queries !== null && hybridQueries !== null) {
    const bm25Ids = bm25Queries.map((entry) => entry.queryId).sort(compareIds);
    const hybridIds = hybridQueries.map((entry) => entry.queryId).sort(compareIds);
    if (bm25Ids.join("\n") !== hybridIds.join("\n")) {
      errors.push("queries.bm25 and queries.hybrid must cover the same query ids");
    }
    if (metricsRecord !== null) {
      const bm25Metrics = metricsRecord.bm25;
      const hybridMetrics = metricsRecord.hybrid;
      if (
        isMetricBlock(bm25Metrics) &&
        bm25Queries.length > 0 &&
        !metricsEqual(aggregateMetrics(bm25Queries), bm25Metrics)
      ) {
        errors.push(
          "metrics.bm25 does not reproduce the aggregate of queries.bm25; regenerate the reviewed baseline",
        );
      }
      if (
        isMetricBlock(hybridMetrics) &&
        hybridQueries.length > 0 &&
        !metricsEqual(aggregateMetrics(hybridQueries), hybridMetrics)
      ) {
        errors.push(
          "metrics.hybrid does not reproduce the aggregate of queries.hybrid; regenerate the reviewed baseline",
        );
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, kind: "invalid", errors, migrationPath: BASELINE_MIGRATION_PATH };
  }
  return { ok: true, baseline: value as unknown as RetrievalBaseline };
}

function evaluatorIdentityMismatch(
  path: RetrievalPath,
  baselineDigest: string,
  actualDigest: string,
): string | null {
  if (baselineDigest === actualDigest) return null;
  const extra =
    path === "hybrid"
      ? "embedding model identity or RRF/ranking configuration changed"
      : "bm25 ranking or evaluator configuration changed";
  return `${path} evaluator digest baseline=${baselineDigest} actual=${actualDigest} (${extra}); ${BASELINE_MIGRATION_PATH}`;
}

/** Compare dataset identity and per-path evaluator identity against a baseline. */
export function identityMismatches(
  dataset: RetrievalDataset,
  evaluatorDigests: { bm25: string; hybrid: string },
  baseline: RetrievalBaseline,
): { bm25: string | null; hybrid: string | null } {
  const common: string[] = [];
  if (baseline.datasetSchemaVersion !== dataset.schemaVersion) {
    common.push(
      `dataset schemaVersion baseline=${baseline.datasetSchemaVersion} actual=${dataset.schemaVersion}`,
    );
  }
  if (baseline.datasetRevision !== dataset.revision) {
    common.push(`dataset revision baseline=${baseline.datasetRevision} actual=${dataset.revision}`);
  }
  const digest = datasetContentDigest(dataset);
  if (baseline.datasetDigest !== digest) {
    common.push(`dataset contentDigest baseline=${baseline.datasetDigest} actual=${digest}`);
  }
  if (common.length > 0) {
    const reason = `${common.join("; ")}; ${BASELINE_MIGRATION_PATH}`;
    return { bm25: reason, hybrid: reason };
  }
  return {
    bm25: evaluatorIdentityMismatch("bm25", baseline.evaluatorDigests.bm25, evaluatorDigests.bm25),
    hybrid: evaluatorIdentityMismatch(
      "hybrid",
      baseline.evaluatorDigests.hybrid,
      evaluatorDigests.hybrid,
    ),
  };
}

export interface CandidateBaselineInput {
  dataset: RetrievalDataset;
  bm25: QueryMeasurement[];
  hybrid: QueryMeasurement[];
  evaluatorDigests: { bm25: string; hybrid: string };
  recordedAtUtc: string;
  baselineVersion?: number;
  retrieval?: string;
  note?: string;
}

const DEFAULT_RETRIEVAL_DESCRIPTION =
  "bm25 = FTS5/bm25 (packages/storage/src/retrieval.ts); hybrid = bm25 + fastembed bge-small-en-v1.5 cosine ranks fused by RRF (packages/storage/src/embeddings.ts), both over in-memory libSQL";

const DEFAULT_NOTE =
  "Retrieval regression baseline (issue #287): dataset schema/revision/content digest and per-path evaluator identity gate comparison; per-query hit, recall@k, reciprocal rank, ranked evidence IDs, and unmapped hit counts are retained. Authorial labels over a synthetic corpus measure retrieval behavior only — NOT factual answer quality (evaluate-retrieval skill). Candidate outputs are never accepted automatically; update only by a reviewed change from a trusted reference revision, keeping the prior baseline in git history.";

function sortMeasurementsById(entries: readonly QueryMeasurement[]): QueryMeasurement[] {
  return [...entries].sort((a, b) => compareIds(a.queryId, b.queryId));
}

/** Build a candidate baseline object; never writes and never auto-accepts it. */
export function buildCandidateBaseline(input: CandidateBaselineInput): RetrievalBaseline {
  const bm25 = sortMeasurementsById(input.bm25);
  const hybrid = sortMeasurementsById(input.hybrid);
  return {
    schemaVersion: RETRIEVAL_BASELINE_SCHEMA_VERSION,
    baselineVersion: input.baselineVersion ?? RETRIEVAL_BASELINE_VERSION,
    dataset: "retrieval.json",
    datasetSchemaVersion: input.dataset.schemaVersion,
    datasetRevision: input.dataset.revision,
    datasetDigest: datasetContentDigest(input.dataset),
    evaluatorDigests: {
      bm25: input.evaluatorDigests.bm25,
      hybrid: input.evaluatorDigests.hybrid,
    },
    recordedAtUtc: input.recordedAtUtc,
    retrieval: input.retrieval ?? DEFAULT_RETRIEVAL_DESCRIPTION,
    note: input.note ?? DEFAULT_NOTE,
    metrics: {
      bm25: aggregateMetrics(bm25),
      hybrid: aggregateMetrics(hybrid),
    },
    queries: { bm25, hybrid },
  };
}
