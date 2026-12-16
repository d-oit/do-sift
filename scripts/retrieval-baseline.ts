/**
 * Retrieval baseline candidate generator (issue #287). Separate from CI
 * verification and read-only: prints a reviewed-change candidate JSON to
 * stdout and never writes or replaces evals/baselines/retrieval-baseline.json.
 * Run it from a trusted reference revision on the frozen dataset, review the
 * diff, then commit the replacement as its own reviewed change.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildCandidateBaseline } from "./retrieval/baseline.js";
import {
  evaluatorDigest,
  validateRetrievalDataset,
  type RetrievalDataset,
} from "./retrieval/dataset.js";
import { measureRetrievalDataset } from "./retrieval/run.js";

const ROOT = process.cwd();
const DATASET_PATH = join(ROOT, "evals", "datasets", "retrieval.json");

async function main(): Promise<number> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repository-relative dataset path under process.cwd()
  if (!existsSync(DATASET_PATH)) {
    console.error(`retrieval baseline candidate: dataset missing: ${DATASET_PATH}`);
    return 1;
  }
  let parsed: unknown;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repository-relative dataset path under process.cwd()
    parsed = JSON.parse(readFileSync(DATASET_PATH, "utf8")) as unknown;
  } catch (error) {
    console.error(
      `retrieval baseline candidate: dataset is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
  const errors = validateRetrievalDataset(parsed);
  if (errors.length > 0) {
    console.error(`retrieval baseline candidate: dataset invalid:\n- ${errors.join("\n- ")}`);
    return 1;
  }
  const dataset = parsed as RetrievalDataset;
  const measurements = await measureRetrievalDataset(dataset, ROOT);
  const candidate = buildCandidateBaseline({
    dataset,
    bm25: measurements.bm25,
    hybrid: measurements.hybrid,
    evaluatorDigests: {
      bm25: evaluatorDigest(measurements.evaluator.bm25),
      hybrid: evaluatorDigest(measurements.evaluator.hybrid),
    },
    recordedAtUtc: new Date().toISOString(),
  });
  process.stdout.write(`${JSON.stringify(candidate, null, 2)}\n`);
  return 0;
}

void main().then((code) => {
  process.exitCode = code;
});
