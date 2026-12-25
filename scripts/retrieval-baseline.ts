/**
 * Retrieval baseline candidate generator (issue #287). Separate from CI
 * verification and read-only: prints a reviewed-change candidate JSON to
 * stdout, a readable diff against the current baseline to stderr, and never
 * writes or replaces evals/baselines/retrieval-baseline.json. Run it from a
 * trusted reference revision on the frozen dataset, review the diff, then
 * commit the replacement as its own reviewed change.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildCandidateBaseline,
  formatBaselineCandidateDiff,
  validateBaseline,
  type RetrievalBaseline,
} from "./retrieval/baseline.js";
import {
  evaluatorDigest,
  validateRetrievalDataset,
  type RetrievalDataset,
} from "./retrieval/dataset.js";
import { measureRetrievalDataset, type RetrievalMeasurements } from "./retrieval/run.js";

const DATASET_RELATIVE = join("evals", "datasets", "retrieval.json");
const BASELINE_RELATIVE = join("evals", "baselines", "retrieval-baseline.json");

export interface RetrievalBaselineCandidateOptions {
  measure?: (dataset: RetrievalDataset, root: string) => Promise<RetrievalMeasurements>;
  recordedAtUtc?: string;
}

export interface RetrievalBaselineCandidateResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function failure(stderr: string): RetrievalBaselineCandidateResult {
  return { exitCode: 1, stdout: "", stderr };
}

function readJson(path: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repository-relative dataset/baseline paths under the chosen root
    return { ok: true, value: JSON.parse(readFileSync(path, "utf8")) as unknown };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function existingBaselineReview(baselinePath: string, candidate: RetrievalBaseline): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repository-relative baseline path under the chosen root
  if (!existsSync(baselinePath)) {
    return `retrieval baseline candidate: no existing baseline at ${baselinePath}; candidate is new.\n`;
  }
  const read = readJson(baselinePath);
  if (!read.ok) {
    return `retrieval baseline candidate: existing baseline unreadable (${read.error}); emitting candidate without a diff.\n`;
  }
  const validation = validateBaseline(read.value);
  if (!validation.ok) {
    const reason =
      validation.kind === "legacy"
        ? "existing baseline is legacy and cannot be diffed"
        : `existing baseline is invalid and cannot be diffed (${validation.errors.join("; ")})`;
    return `retrieval baseline candidate: ${reason}; emitting candidate without a diff.\n`;
  }
  return `${formatBaselineCandidateDiff(validation.baseline, candidate)}\n`;
}

/** Build a candidate baseline and a review diff without writing the baseline file. */
export async function runRetrievalBaselineCandidate(
  root: string,
  options: RetrievalBaselineCandidateOptions = {},
): Promise<RetrievalBaselineCandidateResult> {
  const datasetPath = join(root, DATASET_RELATIVE);
  const baselinePath = join(root, BASELINE_RELATIVE);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repository-relative dataset path under the chosen root
  if (!existsSync(datasetPath)) {
    return failure(`retrieval baseline candidate: dataset missing: ${datasetPath}\n`);
  }
  const datasetRead = readJson(datasetPath);
  if (!datasetRead.ok) {
    return failure(
      `retrieval baseline candidate: dataset is not valid JSON: ${datasetRead.error}\n`,
    );
  }
  const errors = validateRetrievalDataset(datasetRead.value);
  if (errors.length > 0) {
    return failure(`retrieval baseline candidate: dataset invalid:\n- ${errors.join("\n- ")}\n`);
  }
  const dataset = datasetRead.value as RetrievalDataset;
  const measure = options.measure ?? measureRetrievalDataset;
  const measurements = await measure(dataset, root);
  const candidate = buildCandidateBaseline({
    dataset,
    bm25: measurements.bm25,
    hybrid: measurements.hybrid,
    evaluatorDigests: {
      bm25: evaluatorDigest(measurements.evaluator.bm25),
      hybrid: evaluatorDigest(measurements.evaluator.hybrid),
    },
    recordedAtUtc: options.recordedAtUtc ?? new Date().toISOString(),
  });
  return {
    exitCode: 0,
    stdout: `${JSON.stringify(candidate, null, 2)}\n`,
    stderr: existingBaselineReview(baselinePath, candidate),
  };
}

const entrypoint = process.argv.at(1);
const isEntrypoint =
  entrypoint !== undefined &&
  (entrypoint.endsWith("retrieval-baseline.ts") || entrypoint.endsWith("retrieval-baseline.js"));
if (isEntrypoint) {
  void runRetrievalBaselineCandidate(process.cwd()).then((result) => {
    if (result.stdout !== "") process.stdout.write(result.stdout);
    if (result.stderr !== "") process.stderr.write(result.stderr);
    process.exitCode = result.exitCode;
  });
}
