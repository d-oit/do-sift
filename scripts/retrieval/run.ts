/**
 * Offline retrieval evaluation runner (issue #287). Deterministic in-memory
 * libSQL + local fastembed; no live search, no LLM calls, no baseline writes.
 * Baseline writes are deliberately confined to the separate reviewed
 * candidate command in `scripts/retrieval-baseline.ts`.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createClient, type Client } from "@libsql/client";
import {
  applyMigrations,
  backfillPassageEmbeddings,
  createFastEmbedEmbedder,
  EMBEDDING_MODEL_ID,
  hybridSearch,
  loadMigrations,
  Repositories,
  RRF_K,
  searchPassages,
} from "@do-sift/storage";
import {
  BASELINE_MIGRATION_PATH,
  identityMismatches,
  validateBaseline,
  type RetrievalBaseline,
} from "./baseline.js";
import {
  evaluatePath,
  measureQueries,
  summarizeGroups,
  type GroupedRetrievalMetrics,
  type MissingPair,
  type PathEvaluation,
  type QueryMeasurement,
  type QueryTransition,
  type RetrievalCheck,
  type RetrievalMetrics,
} from "./compare.js";
import {
  bm25EvaluatorIdentity,
  compareIds,
  datasetIdentity,
  datasetContentDigest,
  evaluatorDigest,
  hybridEvaluatorIdentity,
  validateRetrievalDataset,
  type EvaluatorIdentity,
  type RetrievalDataset,
} from "./dataset.js";

export interface RetrievalMeasurements {
  bm25: QueryMeasurement[];
  hybrid: QueryMeasurement[];
  evaluator: { bm25: EvaluatorIdentity; hybrid: EvaluatorIdentity };
}

export interface RetrievalEvidencePath {
  evaluator: EvaluatorIdentity;
  evaluatorDigest: string;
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
  requiredFailures: string[];
  primaryFailures: string[];
  grouped: GroupedRetrievalMetrics;
  passed: boolean;
}

export interface RetrievalEvidence {
  schemaVersion: 1;
  dataset: {
    file: string;
    schemaVersion: number;
    revision: number;
    contentDigest: string;
  };
  baseline: {
    file: string;
    schemaVersion: number;
    baselineVersion: number;
    datasetSchemaVersion: number;
    datasetRevision: number;
    datasetDigest: string;
    evaluatorDigests: { bm25: string; hybrid: string };
  };
  paths: { bm25: RetrievalEvidencePath; hybrid: RetrievalEvidencePath };
  passed: boolean;
}

export interface RetrievalRunResult {
  checks: RetrievalCheck[];
  evidence: RetrievalEvidence | null;
}

const DATASET_RELATIVE = "evals/datasets/retrieval.json";
const BASELINE_RELATIVE = "evals/baselines/retrieval-baseline.json";

interface SeededCorpus {
  client: Client;
  passageToCorpusId: Map<string, string>;
}

async function seedCorpus(dataset: RetrievalDataset): Promise<SeededCorpus> {
  const client = createClient({ url: ":memory:" });
  await applyMigrations(client, loadMigrations("migrations"));
  const repos = new Repositories(client);
  await repos.owners.ensure("eval-owner", "Retrieval Eval");
  const passageToCorpusId = new Map<string, string>();
  for (const passage of dataset.corpus) {
    const documentId = await repos.documents.insert({
      ownerId: "eval-owner",
      canonicalUrl: `https://eval.test/${passage.id}`,
      originalUrl: `https://eval.test/${passage.id}`,
      contentHash: `eval-${passage.id}-0000000000000000000000000000`,
      fetchedAt: "2026-09-13T00:00:00Z",
      rawText: passage.text,
    });
    const passageId = await repos.passages.insert({
      ownerId: "eval-owner",
      documentId,
      excerpt: passage.text,
      extractionStatus: "ok",
    });
    passageToCorpusId.set(passageId, passage.id);
  }
  return { client, passageToCorpusId };
}

/** Measure both offline paths with stable query IDs and retained evidence ranks. */
export async function measureRetrievalDataset(
  dataset: RetrievalDataset,
  root: string,
): Promise<RetrievalMeasurements> {
  const { client, passageToCorpusId } = await seedCorpus(dataset);
  try {
    const bm25 = await measureQueries(dataset, passageToCorpusId, (question, k) =>
      searchPassages(client, "eval-owner", question, k, undefined, undefined, undefined, "default"),
    );
    const embedder = await createFastEmbedEmbedder({
      cacheDir: join(root, ".fastembed_cache"),
    });
    await backfillPassageEmbeddings(client, "eval-owner", embedder, { tenantId: "default" });
    const hybrid = await measureQueries(dataset, passageToCorpusId, (question, k) =>
      hybridSearch(
        client,
        "eval-owner",
        question,
        k,
        embedder,
        undefined,
        undefined,
        undefined,
        "default",
      ),
    );
    const measurements: RetrievalMeasurements = {
      bm25,
      hybrid,
      evaluator: {
        bm25: bm25EvaluatorIdentity(),
        hybrid: hybridEvaluatorIdentity(embedder.modelId, RRF_K),
      },
    };
    await client.close();
    return measurements;
  } catch (error) {
    await client.close();
    throw error;
  }
}

function readJson(path: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- caller passes only fixed eval dataset/baseline paths under the chosen repository root
    return { ok: true, value: JSON.parse(readFileSync(path, "utf8")) as unknown };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function pathEvidence(
  evaluation: PathEvaluation,
  evaluator: EvaluatorIdentity,
  digest: string,
  dataset: RetrievalDataset,
  actual: readonly QueryMeasurement[],
): RetrievalEvidencePath {
  return {
    evaluator,
    evaluatorDigest: digest,
    metrics: evaluation.metrics,
    floor: evaluation.floor,
    primaryMetrics: evaluation.primaryMetrics,
    primaryFloor: evaluation.primaryFloor,
    paraphraseMetrics: evaluation.paraphraseMetrics,
    paraphraseFloor: evaluation.paraphraseFloor,
    transitions: evaluation.transitions,
    losses: evaluation.losses,
    improvements: evaluation.improvements,
    unchangedFailures: evaluation.unchangedFailures,
    missingPairs: evaluation.missingPairs,
    requiredFailures: evaluation.requiredFailures.map((failure) => failure.queryId),
    primaryFailures: evaluation.primaryFailures.map((failure) => failure.queryId),
    grouped: summarizeGroups(dataset, actual),
    passed: evaluation.passed,
  };
}

export interface RetrievalRunOptions {
  measure?: (dataset: RetrievalDataset, root: string) => Promise<RetrievalMeasurements>;
}

/** Verify the frozen retrieval dataset against the reviewed baseline, read-only. */
export async function runRetrievalEvaluation(
  root: string,
  options: RetrievalRunOptions = {},
): Promise<RetrievalRunResult> {
  const datasetPath = join(root, DATASET_RELATIVE);
  const baselinePath = join(root, BASELINE_RELATIVE);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repository-relative eval dataset path
  if (!existsSync(datasetPath)) {
    return { checks: [{ name: "dataset exists", ok: false, detail: datasetPath }], evidence: null };
  }
  const datasetRead = readJson(datasetPath);
  if (!datasetRead.ok) {
    return {
      checks: [{ name: "dataset readable", ok: false, detail: datasetRead.error }],
      evidence: null,
    };
  }
  const datasetErrors = validateRetrievalDataset(datasetRead.value);
  if (datasetErrors.length > 0) {
    return {
      checks: datasetErrors.map((error) => ({
        name: "dataset contract",
        ok: false,
        detail: error,
      })),
      evidence: null,
    };
  }
  const dataset = datasetRead.value as RetrievalDataset;
  const identity = datasetIdentity(dataset);
  const bm25Identity = bm25EvaluatorIdentity();
  const hybridIdentity = hybridEvaluatorIdentity(EMBEDDING_MODEL_ID, RRF_K);
  const evaluatorDigests = {
    bm25: evaluatorDigest(bm25Identity),
    hybrid: evaluatorDigest(hybridIdentity),
  };
  const measure = options.measure ?? measureRetrievalDataset;

  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repository-relative baseline path
  if (!existsSync(baselinePath)) {
    const measured = await measure(dataset, root);
    console.error(
      `  FAIL retrieval baseline exists — record evals/baselines/retrieval-baseline.json from these measured metrics (candidate command: npm run eval:retrieval-baseline): bm25=${JSON.stringify(aggregate(measured.bm25))} hybrid=${JSON.stringify(aggregate(measured.hybrid))}`,
    );
    return {
      checks: [{ name: "baseline exists", ok: false, detail: baselinePath }],
      evidence: null,
    };
  }
  const baselineRead = readJson(baselinePath);
  if (!baselineRead.ok) {
    return {
      checks: [{ name: "baseline readable", ok: false, detail: baselineRead.error }],
      evidence: null,
    };
  }
  const baselineValidation = validateBaseline(baselineRead.value);
  if (!baselineValidation.ok) {
    return {
      checks: [
        {
          name:
            baselineValidation.kind === "legacy"
              ? "baseline legacy migration required"
              : "baseline contract",
          ok: false,
          detail: `${baselineValidation.errors.join("; ")}; migration: ${baselineValidation.migrationPath}`,
        },
      ],
      evidence: null,
    };
  }
  const baseline: RetrievalBaseline = baselineValidation.baseline;
  const mismatches = identityMismatches(dataset, evaluatorDigests, baseline);
  const mismatchChecks: RetrievalCheck[] = [];
  if (mismatches.bm25 !== null) {
    mismatchChecks.push({
      name: "baseline identity (bm25)",
      ok: false,
      detail: mismatches.bm25,
    });
  }
  if (mismatches.hybrid !== null) {
    mismatchChecks.push({
      name: "baseline identity (hybrid)",
      ok: false,
      detail: mismatches.hybrid,
    });
  }
  if (mismatchChecks.length > 0) return { checks: mismatchChecks, evidence: null };

  const measurements = await measure(dataset, root);
  const actualBm25 = [...measurements.bm25].sort((a, b) => compareIds(a.queryId, b.queryId));
  const actualHybrid = [...measurements.hybrid].sort((a, b) => compareIds(a.queryId, b.queryId));
  const requiredIds = new Set(
    dataset.queries.filter((query) => query.required).map((query) => query.id),
  );
  const bm25Eval = evaluatePath({
    path: "bm25",
    baselineQueries: baseline.queries.bm25,
    actualQueries: actualBm25,
    floor: baseline.metrics.bm25,
    requiredIds,
  });
  const hybridEval = evaluatePath({
    path: "hybrid",
    baselineQueries: baseline.queries.hybrid,
    actualQueries: actualHybrid,
    floor: baseline.metrics.hybrid,
    requiredIds,
  });
  const evidence: RetrievalEvidence = {
    schemaVersion: 1,
    dataset: {
      file: DATASET_RELATIVE,
      schemaVersion: identity.schemaVersion,
      revision: identity.revision,
      contentDigest: identity.contentDigest,
    },
    baseline: {
      file: BASELINE_RELATIVE,
      schemaVersion: baseline.schemaVersion,
      baselineVersion: baseline.baselineVersion,
      datasetSchemaVersion: baseline.datasetSchemaVersion,
      datasetRevision: baseline.datasetRevision,
      datasetDigest: baseline.datasetDigest,
      evaluatorDigests: baseline.evaluatorDigests,
    },
    paths: {
      bm25: pathEvidence(bm25Eval, bm25Identity, evaluatorDigests.bm25, dataset, actualBm25),
      hybrid: pathEvidence(
        hybridEval,
        hybridIdentity,
        evaluatorDigests.hybrid,
        dataset,
        actualHybrid,
      ),
    },
    passed: bm25Eval.passed && hybridEval.passed,
  };
  const checks: RetrievalCheck[] = [
    {
      name: "dataset contract",
      ok: true,
      detail: `schemaVersion ${identity.schemaVersion}, revision ${identity.revision}, digest ${identity.contentDigest}`,
    },
    {
      name: "baseline contract",
      ok: true,
      detail: `schemaVersion ${baseline.schemaVersion}, baselineVersion ${baseline.baselineVersion}, dataset content ${datasetContentDigest(dataset)}`,
    },
    {
      name: "baseline identity matches dataset and evaluator config",
      ok: true,
      detail: `bm25=${evaluatorDigests.bm25} hybrid=${evaluatorDigests.hybrid}`,
    },
    ...bm25Eval.checks,
    ...hybridEval.checks,
  ];
  return { checks, evidence };
}

function aggregate(results: readonly QueryMeasurement[]): RetrievalMetrics {
  if (results.length === 0) return { meanRecallAtK: 0, meanMRR: 0, meanHitRate: 0 };
  let recall = 0;
  let mrr = 0;
  let hits = 0;
  for (const result of results) {
    recall += result.recallAtK;
    mrr += result.reciprocalRank;
    if (result.hit) hits += 1;
  }
  return {
    meanRecallAtK: recall / results.length,
    meanMRR: mrr / results.length,
    meanHitRate: hits / results.length,
  };
}

// Keep the migration path visible to callers that surface failure details.
export { BASELINE_MIGRATION_PATH };
