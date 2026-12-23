/**
 * Live-run artifact identity (plan 124, issue #317).
 *
 * One unique, filesystem-safe run ID per invocation, and exclusive creation for
 * generated filenames, so a same-day retry of the same model cannot truncate an
 * earlier run. Raw provider and model values stay in the artifact's
 * `providerMetadata`; only the filename derivation slugs them.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const RUN_ID_PREFIX = "live-run";
const LIVE_RUN_FILE_SUFFIX = ".json";
const MAX_SLUG_LENGTH = 40;
const MAX_WRITE_ATTEMPTS = 8;

export interface LiveRunIdInput {
  provider: string;
  modelId: string;
  executedAtUtc: string;
}

export interface LiveRunArtifactLocation {
  /** Directory for generated filenames: `evals/quality` in the repository. */
  defaultDir: string;
  /** Explicit `--output` path, written verbatim and overwritten. */
  output?: string;
  /** Explicit `--output-dir`; keeps the generated filename. */
  outputDir?: string;
}

export interface LiveRunArtifactWrite<T extends { runId: string }> {
  /** The artifact about to be written; its `runId` is the first filename candidate. */
  artifact: T;
  /** Rebuilds the artifact for a retry after a filename collision. */
  rebuild: (runId: string) => T;
  /** Prefix shared by every candidate, so retries stay one invocation. */
  runIdBase: string;
  location: LiveRunArtifactLocation;
}

export interface LiveRunArtifactWriteResult<T> {
  artifact: T;
  path: string;
}

export function slugRunIdSegment(value: string, fallback: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/^-+|-+$/gu, "");
  return slug.length > 0 ? slug : fallback;
}

export function sortableUtcStamp(executedAtUtc: string): string {
  return executedAtUtc.replace(/[-:.]/gu, "");
}

export function createRunIdSuffix(): string {
  return randomBytes(4).toString("hex");
}

export function createLiveRunIdBase(input: LiveRunIdInput): string {
  return [
    RUN_ID_PREFIX,
    slugRunIdSegment(input.provider, "unspecified"),
    slugRunIdSegment(input.modelId, "unknown"),
    sortableUtcStamp(input.executedAtUtc),
  ].join("-");
}

export function liveRunArtifactPath(runId: string, location: LiveRunArtifactLocation): string {
  const explicit = explicitOutputPath(location);
  if (explicit !== undefined) return explicit;
  return join(outputDirFor(location), `${runId}${LIVE_RUN_FILE_SUFFIX}`);
}

export function writeLiveRunArtifact<T extends { runId: string }>(
  input: LiveRunArtifactWrite<T>,
): LiveRunArtifactWriteResult<T> {
  const explicit = explicitOutputPath(input.location);
  if (explicit !== undefined) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- explicit --output is the documented caller-selected CLI path, written verbatim
    writeFileSync(explicit, serialize(input.artifact), "utf8");
    return { artifact: input.artifact, path: explicit };
  }

  const dir = outputDirFor(input.location);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- directory is the caller-selected --output-dir or the fixed repository evals/quality path
  mkdirSync(dir, { recursive: true });
  let candidate = input.artifact;
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt += 1) {
    const path = join(dir, `${candidate.runId}${LIVE_RUN_FILE_SUFFIX}`);
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- slugged run ID plus fixed .json suffix under the selected directory; flag wx never overwrites
      writeFileSync(path, serialize(candidate), { encoding: "utf8", flag: "wx" });
      return { artifact: candidate, path };
    } catch (error) {
      if (!isAlreadyExists(error)) throw error;
      candidate = input.rebuild(`${input.runIdBase}-${createRunIdSuffix()}`);
    }
  }
  throw new Error(
    `eval-live: no unique artifact filename in ${dir} after ${MAX_WRITE_ATTEMPTS} attempts`,
  );
}

function outputDirFor(location: LiveRunArtifactLocation): string {
  return location.outputDir !== undefined && location.outputDir.length > 0
    ? location.outputDir
    : location.defaultDir;
}

function explicitOutputPath(location: LiveRunArtifactLocation): string | undefined {
  return location.output !== undefined && location.output.length > 0 ? location.output : undefined;
}

function serialize(artifact: unknown): string {
  return JSON.stringify(artifact, null, 2);
}

function isAlreadyExists(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === "EEXIST"
  );
}
