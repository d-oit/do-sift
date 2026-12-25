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

interface QueryFieldDescriptor {
  label: string;
  value: (measurement: QueryMeasurement) => string | number | boolean;
}

const QUERY_FIELD_DESCRIPTORS: readonly QueryFieldDescriptor[] = [
  { label: "k", value: (measurement) => measurement.k },
  { label: "required", value: (measurement) => measurement.required },
  { label: "paraphraseOf", value: (measurement) => measurement.paraphraseOf ?? "(none)" },
  { label: "hit", value: (measurement) => measurement.hit },
  { label: "recallAtK", value: (measurement) => measurement.recallAtK },
  { label: "reciprocalRank", value: (measurement) => measurement.reciprocalRank },
  {
    label: "rankedEvidenceIds",
    value: (measurement) => JSON.stringify(measurement.rankedEvidenceIds),
  },
  { label: "unmappedHits", value: (measurement) => measurement.unmappedHits },
];

function pushChangedLine(
  lines: string[],
  label: string,
  before: string | number,
  after: string | number,
): void {
  if (before !== after) lines.push(`  ${label}: ${String(before)} -> ${String(after)}`);
}

function pushMetricChange(
  lines: string[],
  label: string,
  before: number | null,
  after: number | null,
): void {
  if (before === after) return;
  if (before === null || after === null) {
    const beforeText = before === null ? "(none)" : String(before);
    const afterText = after === null ? "(none)" : String(after);
    lines.push(`  ${label}: ${beforeText} -> ${afterText}`);
    return;
  }
  const delta = Math.round((after - before) * 1_000_000) / 1_000_000;
  const signed = delta > 0 ? `+${String(delta)}` : String(delta);
  lines.push(`  ${label}: ${String(before)} -> ${String(after)} (${signed})`);
}

function identityDiffLines(existing: RetrievalBaseline, candidate: RetrievalBaseline): string[] {
  const lines: string[] = [];
  pushChangedLine(lines, "schemaVersion", existing.schemaVersion, candidate.schemaVersion);
  pushChangedLine(lines, "baselineVersion", existing.baselineVersion, candidate.baselineVersion);
  pushChangedLine(lines, "dataset", existing.dataset, candidate.dataset);
  pushChangedLine(
    lines,
    "datasetSchemaVersion",
    existing.datasetSchemaVersion,
    candidate.datasetSchemaVersion,
  );
  pushChangedLine(lines, "datasetRevision", existing.datasetRevision, candidate.datasetRevision);
  pushChangedLine(lines, "datasetDigest", existing.datasetDigest, candidate.datasetDigest);
  pushChangedLine(
    lines,
    "evaluatorDigests.bm25",
    existing.evaluatorDigests.bm25,
    candidate.evaluatorDigests.bm25,
  );
  pushChangedLine(
    lines,
    "evaluatorDigests.hybrid",
    existing.evaluatorDigests.hybrid,
    candidate.evaluatorDigests.hybrid,
  );
  return lines;
}

function metadataDiffLines(existing: RetrievalBaseline, candidate: RetrievalBaseline): string[] {
  const lines: string[] = [];
  pushChangedLine(lines, "recordedAtUtc", existing.recordedAtUtc, candidate.recordedAtUtc);
  pushChangedLine(lines, "retrieval", existing.retrieval, candidate.retrieval);
  pushChangedLine(lines, "note", existing.note, candidate.note);
  return lines;
}

function isPrimaryQuery(entry: QueryMeasurement): boolean {
  return entry.paraphraseOf === undefined;
}

function groupMetrics(
  queries: readonly QueryMeasurement[],
  group: "primary" | "paraphrase",
): RetrievalMetrics | null {
  const selected = queries.filter((entry) =>
    group === "primary" ? isPrimaryQuery(entry) : !isPrimaryQuery(entry),
  );
  return selected.length === 0 ? null : aggregateMetrics(selected);
}

function pushGroupMetricChanges(
  lines: string[],
  prefix: string,
  before: RetrievalMetrics | null,
  after: RetrievalMetrics | null,
): void {
  pushMetricChange(
    lines,
    `${prefix}.meanRecallAtK`,
    before === null ? null : before.meanRecallAtK,
    after === null ? null : after.meanRecallAtK,
  );
  pushMetricChange(
    lines,
    `${prefix}.meanMRR`,
    before === null ? null : before.meanMRR,
    after === null ? null : after.meanMRR,
  );
  pushMetricChange(
    lines,
    `${prefix}.meanHitRate`,
    before === null ? null : before.meanHitRate,
    after === null ? null : after.meanHitRate,
  );
}

function pushPathMetricChanges(
  lines: string[],
  path: RetrievalPath,
  beforeAll: RetrievalMetrics,
  afterAll: RetrievalMetrics,
  beforeQueries: readonly QueryMeasurement[],
  afterQueries: readonly QueryMeasurement[],
): void {
  pushMetricChange(lines, `${path}.meanRecallAtK`, beforeAll.meanRecallAtK, afterAll.meanRecallAtK);
  pushMetricChange(lines, `${path}.meanMRR`, beforeAll.meanMRR, afterAll.meanMRR);
  pushMetricChange(lines, `${path}.meanHitRate`, beforeAll.meanHitRate, afterAll.meanHitRate);
  pushGroupMetricChanges(
    lines,
    `${path}.primary`,
    groupMetrics(beforeQueries, "primary"),
    groupMetrics(afterQueries, "primary"),
  );
  pushGroupMetricChanges(
    lines,
    `${path}.paraphrase`,
    groupMetrics(beforeQueries, "paraphrase"),
    groupMetrics(afterQueries, "paraphrase"),
  );
}

function metricDiffLines(existing: RetrievalBaseline, candidate: RetrievalBaseline): string[] {
  const lines: string[] = [];
  pushPathMetricChanges(
    lines,
    "bm25",
    existing.metrics.bm25,
    candidate.metrics.bm25,
    existing.queries.bm25,
    candidate.queries.bm25,
  );
  pushPathMetricChanges(
    lines,
    "hybrid",
    existing.metrics.hybrid,
    candidate.metrics.hybrid,
    existing.queries.hybrid,
    candidate.queries.hybrid,
  );
  return lines;
}

function measurementSummary(measurement: QueryMeasurement): string {
  const parts = [
    `hit=${String(measurement.hit)}`,
    `recallAtK=${String(measurement.recallAtK)}`,
    `reciprocalRank=${String(measurement.reciprocalRank)}`,
    `rankedEvidenceIds=${JSON.stringify(measurement.rankedEvidenceIds)}`,
    `unmappedHits=${String(measurement.unmappedHits)}`,
    `k=${String(measurement.k)}`,
    `required=${String(measurement.required)}`,
  ];
  if (measurement.paraphraseOf !== undefined) {
    parts.push(`paraphraseOf=${measurement.paraphraseOf}`);
  }
  return parts.join(" ");
}

function queryDiffLines(
  path: RetrievalPath,
  existingQueries: readonly QueryMeasurement[],
  candidateQueries: readonly QueryMeasurement[],
): string[] {
  const existingById = new Map<string, QueryMeasurement>();
  for (const entry of existingQueries) existingById.set(entry.queryId, entry);
  const candidateById = new Map<string, QueryMeasurement>();
  for (const entry of candidateQueries) candidateById.set(entry.queryId, entry);
  const ids = [...new Set([...existingById.keys(), ...candidateById.keys()])].sort(compareIds);
  const lines: string[] = [];
  for (const queryId of ids) {
    const before = existingById.get(queryId);
    const after = candidateById.get(queryId);
    if (before === undefined) {
      if (after !== undefined) {
        lines.push(`  ${path}/${queryId}: added (${measurementSummary(after)})`);
      }
      continue;
    }
    if (after === undefined) {
      lines.push(`  ${path}/${queryId}: removed (${measurementSummary(before)})`);
      continue;
    }
    const changes: string[] = [];
    for (const field of QUERY_FIELD_DESCRIPTORS) {
      const beforeValue = field.value(before);
      const afterValue = field.value(after);
      if (beforeValue !== afterValue) {
        changes.push(`    ${field.label}: ${String(beforeValue)} -> ${String(afterValue)}`);
      }
    }
    if (changes.length > 0) lines.push(`  ${path}/${queryId}:`, ...changes);
  }
  return lines;
}

function appendDiffSection(lines: string[], heading: string, entries: readonly string[]): void {
  if (entries.length === 0) {
    lines.push(`${heading}: unchanged`);
    return;
  }
  lines.push(`${heading}:`, ...entries);
}

/** Format a readable review diff between the current baseline and a candidate. */
export function formatBaselineCandidateDiff(
  existing: RetrievalBaseline,
  candidate: RetrievalBaseline,
): string {
  const lines = ["retrieval baseline candidate diff:"];
  appendDiffSection(lines, "identity", identityDiffLines(existing, candidate));
  appendDiffSection(lines, "metadata", metadataDiffLines(existing, candidate));
  appendDiffSection(lines, "metrics", metricDiffLines(existing, candidate));
  const queryEntries = [
    ...queryDiffLines("bm25", existing.queries.bm25, candidate.queries.bm25),
    ...queryDiffLines("hybrid", existing.queries.hybrid, candidate.queries.hybrid),
  ];
  appendDiffSection(lines, "queries", queryEntries);
  return lines.join("\n");
}

function pushReconfirmScalarLine(
  lines: string[],
  label: string,
  saved: string | number | boolean,
  measured: string | number | boolean,
): void {
  if (saved !== measured) {
    lines.push(`${label}: saved=${String(saved)} measured=${String(measured)}`);
  }
}

function pushReconfirmMetricLine(
  lines: string[],
  label: string,
  saved: number,
  measured: number,
): void {
  if (Math.abs(saved - measured) > METRIC_EPSILON) {
    lines.push(`${label}: saved=${String(saved)} measured=${String(measured)}`);
  }
}

function pushReconfirmPathMetricLines(
  lines: string[],
  path: string,
  saved: RetrievalMetrics,
  measured: RetrievalMetrics,
): void {
  pushReconfirmMetricLine(
    lines,
    `${path}.meanRecallAtK`,
    saved.meanRecallAtK,
    measured.meanRecallAtK,
  );
  pushReconfirmMetricLine(lines, `${path}.meanMRR`, saved.meanMRR, measured.meanMRR);
  pushReconfirmMetricLine(lines, `${path}.meanHitRate`, saved.meanHitRate, measured.meanHitRate);
}

function pushReconfirmQueryLines(
  lines: string[],
  path: RetrievalPath,
  savedQueries: readonly QueryMeasurement[],
  measuredQueries: readonly QueryMeasurement[],
): void {
  const savedById = new Map<string, QueryMeasurement>();
  for (const entry of savedQueries) savedById.set(entry.queryId, entry);
  const measuredById = new Map<string, QueryMeasurement>();
  for (const entry of measuredQueries) measuredById.set(entry.queryId, entry);
  const savedIds = [...savedById.keys()].sort(compareIds);
  const measuredIds = [...measuredById.keys()].sort(compareIds);
  if (savedIds.join(",") !== measuredIds.join(",")) {
    lines.push(
      `queries.${path} ids: saved=${savedIds.join(",")} measured=${measuredIds.join(",")}`,
    );
  }
  for (const queryId of savedIds) {
    const saved = savedById.get(queryId);
    const measured = measuredById.get(queryId);
    if (saved === undefined || measured === undefined) continue;
    for (const field of QUERY_FIELD_DESCRIPTORS) {
      const savedValue = field.value(saved);
      const measuredValue = field.value(measured);
      if (savedValue !== measuredValue) {
        lines.push(
          `queries.${path}/${queryId}.${field.label}: saved=${String(savedValue)} measured=${String(measuredValue)}`,
        );
      }
    }
  }
}

/**
 * Compare a saved candidate with a fresh measurement of the same dataset.
 * Every field except `recordedAtUtc` must match; metrics allow METRIC_EPSILON.
 */
export function reconfirmMismatches(
  saved: RetrievalBaseline,
  measured: RetrievalBaseline,
): string[] {
  const lines: string[] = [];
  pushReconfirmScalarLine(lines, "schemaVersion", saved.schemaVersion, measured.schemaVersion);
  pushReconfirmScalarLine(
    lines,
    "baselineVersion",
    saved.baselineVersion,
    measured.baselineVersion,
  );
  pushReconfirmScalarLine(lines, "dataset", saved.dataset, measured.dataset);
  pushReconfirmScalarLine(
    lines,
    "datasetSchemaVersion",
    saved.datasetSchemaVersion,
    measured.datasetSchemaVersion,
  );
  pushReconfirmScalarLine(
    lines,
    "datasetRevision",
    saved.datasetRevision,
    measured.datasetRevision,
  );
  pushReconfirmScalarLine(lines, "datasetDigest", saved.datasetDigest, measured.datasetDigest);
  pushReconfirmScalarLine(
    lines,
    "evaluatorDigests.bm25",
    saved.evaluatorDigests.bm25,
    measured.evaluatorDigests.bm25,
  );
  pushReconfirmScalarLine(
    lines,
    "evaluatorDigests.hybrid",
    saved.evaluatorDigests.hybrid,
    measured.evaluatorDigests.hybrid,
  );
  pushReconfirmScalarLine(lines, "retrieval", saved.retrieval, measured.retrieval);
  pushReconfirmScalarLine(lines, "note", saved.note, measured.note);
  pushReconfirmPathMetricLines(lines, "metrics.bm25", saved.metrics.bm25, measured.metrics.bm25);
  pushReconfirmPathMetricLines(
    lines,
    "metrics.hybrid",
    saved.metrics.hybrid,
    measured.metrics.hybrid,
  );
  pushReconfirmQueryLines(lines, "bm25", saved.queries.bm25, measured.queries.bm25);
  pushReconfirmQueryLines(lines, "hybrid", saved.queries.hybrid, measured.queries.hybrid);
  return lines;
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
