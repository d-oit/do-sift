/**
 * Guarded retrieval baseline apply command (plan 132). Validates a saved
 * candidate, re-measures the frozen dataset to confirm the candidate still
 * matches, prints the review diff, and writes
 * evals/baselines/retrieval-baseline.json atomically only when --apply is
 * passed. `eval:retrieval-baseline` stays read-only.
 */
import { randomBytes } from "node:crypto";
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  formatBaselineCandidateDiff,
  reconfirmMismatches,
  validateBaseline,
  type RetrievalBaseline,
} from "./retrieval/baseline.js";
import {
  BASELINE_RELATIVE,
  measureCandidateBaseline,
  readExistingBaseline,
  readJson,
  type RetrievalBaselineCandidateOptions,
} from "./retrieval-baseline.js";

const USAGE =
  "usage: npm --silent run eval:retrieval-baseline:apply -- <candidate.json> [--apply]\n";

export interface RetrievalBaselineApplyOptions extends RetrievalBaselineCandidateOptions {
  apply?: boolean;
}

export interface RetrievalBaselineApplyResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type RetrievalBaselineApplyArgs =
  { ok: true; candidatePath: string; apply: boolean } | { ok: false; error: string };

function failure(stderr: string): RetrievalBaselineApplyResult {
  return { exitCode: 1, stdout: "", stderr };
}

export function parseRetrievalBaselineApplyArgs(
  argv: readonly string[],
): RetrievalBaselineApplyArgs {
  let candidatePath: string | null = null;
  let apply = false;
  for (const arg of argv) {
    if (arg === "--apply") {
      apply = true;
      continue;
    }
    if (arg.startsWith("-")) {
      return {
        ok: false,
        error: `retrieval baseline apply: unknown argument ${arg}\n${USAGE}`,
      };
    }
    if (candidatePath !== null) {
      return {
        ok: false,
        error: `retrieval baseline apply: expected one candidate path, got extra argument ${arg}\n${USAGE}`,
      };
    }
    candidatePath = arg;
  }
  if (candidatePath === null) {
    return { ok: false, error: `retrieval baseline apply: candidate path is required\n${USAGE}` };
  }
  return { ok: true, candidatePath, apply };
}

function applyReview(baselinePath: string, candidate: RetrievalBaseline): string {
  const existing = readExistingBaseline(baselinePath);
  if (existing.kind === "missing") {
    return `retrieval baseline apply: no existing baseline at ${baselinePath}; candidate is new.\n`;
  }
  if (existing.kind === "unreadable") {
    return `retrieval baseline apply: existing baseline unreadable (${existing.error}); no diff available.\n`;
  }
  if (existing.kind === "legacy") {
    return "retrieval baseline apply: existing baseline is legacy; no diff available.\n";
  }
  if (existing.kind === "invalid") {
    return `retrieval baseline apply: existing baseline is invalid (${existing.errors.join("; ")}); no diff available.\n`;
  }
  return `${formatBaselineCandidateDiff(existing.baseline, candidate)}\n`;
}

function writeBaselineAtomically(baselinePath: string, content: string): void {
  const tempPath = `${baselinePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- repository baseline path plus a unique temp name in the same directory
    writeFileSync(tempPath, content, { encoding: "utf8", flag: "wx" });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repository-relative baseline path under the chosen root
    renameSync(tempPath, baselinePath);
  } catch (error) {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- cleanup of the temp file next to the baseline path
      rmSync(tempPath, { force: true });
    } catch {
      // best-effort cleanup; report the original write error
    }
    throw error;
  }
}

/** Validate, re-measure, show the diff, and write only when options.apply is true. */
export async function runRetrievalBaselineApply(
  root: string,
  candidatePath: string,
  options: RetrievalBaselineApplyOptions = {},
): Promise<RetrievalBaselineApplyResult> {
  const savedPath = resolve(root, candidatePath);
  const baselinePath = join(root, BASELINE_RELATIVE);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- candidate path chosen by the operator on the command line
  if (!existsSync(savedPath)) {
    return failure(`retrieval baseline apply: candidate file missing: ${savedPath}\n`);
  }
  const savedRead = readJson(savedPath);
  if (!savedRead.ok) {
    return failure(`retrieval baseline apply: candidate is not valid JSON: ${savedRead.error}\n`);
  }
  const validation = validateBaseline(savedRead.value);
  if (!validation.ok) {
    const kind = validation.kind === "legacy" ? "a legacy baseline" : "an invalid baseline";
    return failure(
      `retrieval baseline apply: saved candidate is ${kind}: ${validation.errors.join("; ")}; ${validation.migrationPath}\n`,
    );
  }
  const candidate = validation.baseline;
  const measured = await measureCandidateBaseline(root, options).catch((error: unknown) => ({
    ok: false as const,
    error: `measurement failed: ${error instanceof Error ? error.message : String(error)}`,
  }));
  if (!measured.ok) {
    return failure(`retrieval baseline apply: ${measured.error}\n`);
  }
  const mismatches = reconfirmMismatches(candidate, measured.candidate);
  if (mismatches.length > 0) {
    return failure(
      `retrieval baseline apply: saved candidate does not match a fresh measurement:\n- ${mismatches.join("\n- ")}\n`,
    );
  }
  const review = applyReview(baselinePath, candidate);
  if (options.apply !== true) {
    return {
      exitCode: 0,
      stdout: `${review}retrieval baseline apply: dry run; baseline not written; pass --apply to write ${baselinePath}\n`,
      stderr: "",
    };
  }
  try {
    writeBaselineAtomically(baselinePath, `${JSON.stringify(candidate, null, 2)}\n`);
  } catch (error) {
    return failure(
      `retrieval baseline apply: could not write baseline ${baselinePath}: ${error instanceof Error ? error.message : String(error)}\n`,
    );
  }
  return {
    exitCode: 0,
    stdout: `${review}retrieval baseline apply: wrote ${baselinePath}\n`,
    stderr: "",
  };
}

const entrypoint = process.argv.at(1);
const isEntrypoint =
  entrypoint !== undefined &&
  (entrypoint.endsWith("retrieval-baseline-apply.ts") ||
    entrypoint.endsWith("retrieval-baseline-apply.js"));
if (isEntrypoint) {
  const parsed = parseRetrievalBaselineApplyArgs(process.argv.slice(2));
  if (!parsed.ok) {
    process.stderr.write(parsed.error);
    process.exitCode = 1;
  } else {
    void runRetrievalBaselineApply(process.cwd(), parsed.candidatePath, {
      apply: parsed.apply,
    }).then((result) => {
      if (result.stdout !== "") process.stdout.write(result.stdout);
      if (result.stderr !== "") process.stderr.write(result.stderr);
      process.exitCode = result.exitCode;
    });
  }
}
