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
export const BASELINE_RELATIVE = join("evals", "baselines", "retrieval-baseline.json");

export interface RetrievalBaselineCandidateOptions {
  measure?: (dataset: RetrievalDataset, root: string) => Promise<RetrievalMeasurements>;
  recordedAtUtc?: string;
}

export interface RetrievalBaselineCandidateResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type MeasuredCandidateBaseline =
  { ok: true; candidate: RetrievalBaseline } | { ok: false; error: string };

export type ExistingBaselineRead =
  | { kind: "missing" }
  | { kind: "unreadable"; error: string }
  | { kind: "legacy" }
  | { kind: "invalid"; errors: string[] }
  | { kind: "valid"; baseline: RetrievalBaseline };

function failure(stderr: string): RetrievalBaselineCandidateResult {
  return { exitCode: 1, stdout: "", stderr };
}

export function readJson(
  path: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repository-relative dataset/baseline paths under the chosen root
    return { ok: true, value: JSON.parse(readFileSync(path, "utf8")) as unknown };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function readExistingBaseline(baselinePath: string): ExistingBaselineRead {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repository-relative baseline path under the chosen root
  if (!existsSync(baselinePath)) return { kind: "missing" };
  const read = readJson(baselinePath);
  if (!read.ok) return { kind: "unreadable", error: read.error };
  const validation = validateBaseline(read.value);
  if (!validation.ok) {
    if (validation.kind === "legacy") return { kind: "legacy" };
    return { kind: "invalid", errors: validation.errors };
  }
  return { kind: "valid", baseline: validation.baseline };
}

function existingBaselineReview(baselinePath: string, candidate: RetrievalBaseline): string {
  const existing = readExistingBaseline(baselinePath);
  if (existing.kind === "missing") {
    return `retrieval baseline candidate: no existing baseline at ${baselinePath}; candidate is new.\n`;
  }
  if (existing.kind === "unreadable") {
    return `retrieval baseline candidate: existing baseline unreadable (${existing.error}); emitting candidate without a diff.\n`;
  }
  if (existing.kind === "legacy") {
    return "retrieval baseline candidate: existing baseline is legacy and cannot be diffed; emitting candidate without a diff.\n";
  }
  if (existing.kind === "invalid") {
    return `retrieval baseline candidate: existing baseline is invalid and cannot be diffed (${existing.errors.join("; ")}); emitting candidate without a diff.\n`;
  }
  return `${formatBaselineCandidateDiff(existing.baseline, candidate)}\n`;
}

/** Measure the frozen dataset and build a candidate baseline in memory. */
export async function measureCandidateBaseline(
  root: string,
  options: RetrievalBaselineCandidateOptions = {},
): Promise<MeasuredCandidateBaseline> {
  const datasetPath = join(root, DATASET_RELATIVE);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repository-relative dataset path under the chosen root
  if (!existsSync(datasetPath)) {
    return { ok: false, error: `dataset missing: ${datasetPath}` };
  }
  const datasetRead = readJson(datasetPath);
  if (!datasetRead.ok) {
    return { ok: false, error: `dataset is not valid JSON: ${datasetRead.error}` };
  }
  const errors = validateRetrievalDataset(datasetRead.value);
  if (errors.length > 0) {
    return { ok: false, error: `dataset invalid:\n- ${errors.join("\n- ")}` };
  }
  const dataset = datasetRead.value as RetrievalDataset;
  const measure = options.measure ?? measureRetrievalDataset;
  const measurements = await measure(dataset, root);
  return {
    ok: true,
    candidate: buildCandidateBaseline({
      dataset,
      bm25: measurements.bm25,
      hybrid: measurements.hybrid,
      evaluatorDigests: {
        bm25: evaluatorDigest(measurements.evaluator.bm25),
        hybrid: evaluatorDigest(measurements.evaluator.hybrid),
      },
      recordedAtUtc: options.recordedAtUtc ?? new Date().toISOString(),
    }),
  };
}

/** Build a candidate baseline and a review diff without writing the baseline file. */
export async function runRetrievalBaselineCandidate(
  root: string,
  options: RetrievalBaselineCandidateOptions = {},
): Promise<RetrievalBaselineCandidateResult> {
  const baselinePath = join(root, BASELINE_RELATIVE);
  const measured = await measureCandidateBaseline(root, options);
  if (!measured.ok) {
    return failure(`retrieval baseline candidate: ${measured.error}\n`);
  }
  return {
    exitCode: 0,
    stdout: `${JSON.stringify(measured.candidate, null, 2)}\n`,
    stderr: existingBaselineReview(baselinePath, measured.candidate),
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
