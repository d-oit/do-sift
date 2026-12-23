/**
 * Capacity-flake auto-retry for the `check-macos` job (issue #311).
 *
 * The hosted macOS fleet sometimes cancels `check (macos, fast + analytics)`
 * before its first step runs: the job shows `conclusion: cancelled` with an
 * empty `steps` array, every other job is green, and `verify-gate` reports
 * `failure` because the cancelled need is not `success`. Nothing about that
 * says anything about the code, but the run is red and the merge waits for a
 * manual `gh run rerun --failed`.
 *
 * Measured in this repository (issue #311):
 *
 * - run 49843973676 (`pull_request`, dependabot semver 7.8.6): every job
 *   `success`, `check (macos, fast + analytics)` `cancelled` with `steps: []`,
 *   `verify-gate` `failure` — the capacity signature.
 * - run 49814432807 (superseded push): `check (linux, node 26)` cancelled
 *   with 14 executed steps alongside the macOS job, run conclusion
 *   `cancelled` — a superseded run, never retried.
 * - run 49897043317: `container (build + smoke)` `failure` with executed
 *   steps — a genuine failure, never retried.
 *
 * The decision is pure (`decideRetry`) so both directions are provable from
 * fixtures; the CLI only reads the Actions API through `gh`, logs the verdict
 * with its reason, and reruns the failed jobs when it qualifies. Every API
 * read fails closed (exit 2): an unreadable run is never assumed retryable.
 *
 * Usage: npx tsx scripts/ci-auto-retry.ts [run-id]
 *        npx tsx scripts/ci-auto-retry.ts --sweep [--limit n]
 * Env:   GH_TOKEN (auth for gh), REPO or GITHUB_REPOSITORY
 * Exit:  0 the decision was reached (a rerun happened, or the run was refused
 *        with a logged reason)
 *        2 the decision could not be reached, or the rerun itself failed
 * Fixture: scripts/test/ci-auto-retry.test.ts
 */

import { spawnSync } from "node:child_process";

/** The CI workflow whose runs are eligible (`name: ci` in ci.yml). */
export const CI_WORKFLOW_FILE = "ci.yml";

/** The macOS job name prefix; the matrix has one member, so the prefix is stable. */
export const MACOS_JOB_PREFIX = "check (macos";

/** The aggregate gate job; its `failure` is the signature, not a cause. */
export const GATE_JOB = "verify-gate";

/**
 * Retries allowed per run. `run_attempt` counts attempts, so attempt N has
 * already consumed N-1 retries: attempts 1..MAX_RETRIES may be retried, and the
 * outcome of attempt `MAX_RETRIES + 1` is terminal, which is what ends the loop.
 *
 * The bound must outlast one capacity window, not one attempt. Run 51141994504
 * (2026-12-22) lost the runner lottery four attempts in a row — queued at
 * 18:55, 19:11, 19:26 and 19:46 UTC, each cancelled ~15 minutes later with no
 * runner ever assigned (`labels: [macos-26]`, `runner_name: null`) while every
 * other job stayed green. The crunch therefore outlasted an hour, so a single
 * retry left the run permanently red and the only recovery was the manual
 * `gh run rerun --failed` this workflow exists to remove.
 *
 * Six attempts cover the measured window plus margin. Raising the bound costs
 * nothing in correctness: every attempt is re-classified from scratch, so a
 * genuine failure is still refused at any attempt.
 */
export const MAX_RETRIES = 5;

export interface RunDocument {
  id?: number;
  status?: string;
  conclusion?: string | null;
  event?: string;
  head_branch?: string | null;
  head_sha?: string;
  run_attempt?: number;
  repository?: { full_name?: string };
  head_repository?: { full_name?: string } | null;
}

export interface JobDocument {
  name?: string;
  conclusion?: string | null;
  run_attempt?: number;
  steps?: unknown[];
}

export interface DecisionInput {
  run: RunDocument;
  jobs: readonly JobDocument[];
  /** `full_name` (`owner/repo`) of the repository this decision runs for. */
  repo: string;
  /**
   * Newest CI run for the same head SHA, as returned by the runs listing.
   * When present and different from `run.id`, the run was superseded.
   */
  latestRunId?: number;
}

export interface Decision {
  retry: boolean;
  reason: string;
}

function refuse(reason: string): Decision {
  return { retry: false, reason };
}

function isMacosJob(name: string | undefined): boolean {
  return name !== undefined && name.startsWith(MACOS_JOB_PREFIX);
}

function attemptOf(document: { run_attempt?: number }): number {
  return document.run_attempt ?? 1;
}

/**
 * Decide whether a failed CI run is the capacity-cancelled macOS flake.
 *
 * Qualifies only when ALL hold (each refusal names the fact that failed):
 * - the run is `completed`/`failure` in this repository;
 * - its head lives in this repository (a fork head is never retried) and it is
 *   either this repository's own `push` to `main` or a `pull_request` run;
 * - no run or job has spent more than `MAX_RETRIES` attempts (so the loop ends);
 * - the run is the newest CI run for its head SHA (a superseded run is never
 *   retried);
 * - the only non-success jobs are exactly one `check (macos…)` job that is
 *   `cancelled` with an empty `steps` array, plus `verify-gate` `failure`.
 *   A genuinely failed job, or a cancellation after steps executed, never
 *   matches.
 */
export function decideRetry(input: DecisionInput): Decision {
  const { run, jobs, repo, latestRunId } = input;

  if (run.repository?.full_name !== repo) {
    return refuse(
      `run belongs to ${run.repository?.full_name ?? "an unknown repository"}, not ${repo}`,
    );
  }
  if (run.status !== "completed") {
    return refuse(`run is ${run.status ?? "not completed"}; only a completed run is classified`);
  }
  if (run.conclusion !== "failure") {
    return refuse(`run concluded ${run.conclusion ?? "null"}, not failure`);
  }
  if (run.head_repository?.full_name !== repo) {
    return refuse(
      `head lives in ${run.head_repository?.full_name ?? "an unknown repository"}; fork heads are never retried`,
    );
  }
  const inScope =
    (run.event === "push" && run.head_branch === "main") || run.event === "pull_request";
  if (!inScope) {
    return refuse(
      `event "${run.event ?? "unknown"}"${run.head_branch === null ? "" : ` on ${run.head_branch ?? "unknown branch"}`} is outside the push-to-main and pull_request scope`,
    );
  }
  if (attemptOf(run) > MAX_RETRIES) {
    return refuse(
      `run attempt ${String(attemptOf(run))} exceeds the ${String(MAX_RETRIES)} permitted retries; already retried`,
    );
  }
  if (latestRunId !== undefined && run.id !== undefined && latestRunId !== run.id) {
    return refuse(`superseded by run ${String(latestRunId)} for the same head`);
  }
  const retriedJob = jobs.find((job) => attemptOf(job) > MAX_RETRIES);
  if (retriedJob !== undefined) {
    return refuse(
      `job "${retriedJob.name ?? "unknown"}" is on attempt ${String(attemptOf(retriedJob))}, past the ${String(MAX_RETRIES)} permitted retries; already retried`,
    );
  }

  const nonSuccess = jobs.filter(
    (job) => job.conclusion !== "success" && job.conclusion !== "skipped",
  );
  if (nonSuccess.length === 0) {
    return refuse("every job succeeded; nothing to retry");
  }
  const others = nonSuccess.filter((job) => !isMacosJob(job.name));
  if (others.length !== 1 || others[0]?.name !== GATE_JOB) {
    const names = others.map((job) => `${job.name ?? "unknown"} (${job.conclusion ?? "null"})`);
    return refuse(
      names.length === 0
        ? "no aggregate gate in the run; the signature is unreadable"
        : `non-success job(s) other than ${GATE_JOB}: ${names.join(", ")}; a genuine failure is never retried`,
    );
  }
  if (others[0]?.conclusion !== "failure") {
    return refuse(`${GATE_JOB} concluded ${others[0]?.conclusion ?? "null"}, not failure`);
  }
  const macosJobs = nonSuccess.filter((job) => isMacosJob(job.name));
  if (macosJobs.length === 0) {
    return refuse(`no "${MACOS_JOB_PREFIX}…)" job in the run; not the capacity signature`);
  }
  const capacityCancelled = macosJobs.filter(
    (job) => job.conclusion === "cancelled" && (job.steps?.length ?? 0) === 0,
  );
  if (capacityCancelled.length !== macosJobs.length) {
    const detail = macosJobs.map(
      (job) =>
        `${job.name ?? "unknown"} ${job.conclusion ?? "null"} with ${String(job.steps?.length ?? 0)} step(s)`,
    );
    return refuse(
      `macOS job did not fail before its first step (${detail.join(", ")}); a superseded or mid-run cancellation is never retried`,
    );
  }

  const cancelledName = capacityCancelled[0]?.name ?? `${MACOS_JOB_PREFIX}…)`;
  return {
    retry: true,
    reason: `capacity-cancelled macOS job "${cancelledName}" (cancelled, 0 steps) is the only non-success job besides ${GATE_JOB}`,
  };
}

export interface CommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

/** Runs `gh` from PATH. The fixture puts a stub there, so every call is recorded. */
export function runGh(args: readonly string[]): CommandResult {
  const result = spawnSync("gh", [...args], { encoding: "utf8" });
  // `stderr` is already a string with `encoding: "utf8"`; a spawn failure puts
  // its reason on `error` instead (gh missing from PATH), so that is the only
  // fallback this needs.
  const stderr = result.stderr === "" ? (result.error?.message ?? "") : result.stderr;
  return { ok: result.status === 0, stdout: result.stdout, stderr };
}

function readJson(
  args: readonly string[],
): { ok: true; value: unknown } | { ok: false; error: string } {
  const result = runGh(args);
  if (!result.ok) {
    return { ok: false, error: (result.stderr.trim() || `gh exited non-zero`).slice(0, 500) };
  }
  try {
    return { ok: true, value: JSON.parse(result.stdout) as unknown };
  } catch {
    return { ok: false, error: "gh returned a non-JSON body" };
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/**
 * Maps the jobs listing onto the decision's shape. The optional fields are
 * assigned conditionally: `exactOptionalPropertyTypes` rejects an explicit
 * `undefined` in an optional property (AGENTS.md, recurring class).
 */
function jobDocuments(document: unknown): JobDocument[] {
  const jobs: JobDocument[] = [];
  for (const entry of asArray(asRecord(document)?.["jobs"])) {
    const job = asRecord(entry);
    if (job === undefined) continue;
    const mapped: JobDocument = {
      conclusion: typeof job["conclusion"] === "string" ? job["conclusion"] : null,
      steps: asArray(job["steps"]),
    };
    if (typeof job["name"] === "string") mapped.name = job["name"];
    if (typeof job["run_attempt"] === "number") mapped.run_attempt = job["run_attempt"];
    jobs.push(mapped);
  }
  return jobs;
}

function runDocuments(document: unknown): RunDocument[] {
  return asArray(asRecord(document)?.["workflow_runs"]).flatMap((entry) => {
    const run = asRecord(entry);
    if (run === undefined) return [];
    return [run as RunDocument];
  });
}

function log(line: string): void {
  console.log(line);
}

function requireRepo(): string | undefined {
  const repo = process.env["REPO"] ?? process.env["GITHUB_REPOSITORY"] ?? "";
  return repo === "" ? undefined : repo;
}

/** The first run of a runs listing, without indexing (so both the repo's
 * `noUncheckedIndexedAccess` and a plainer analysis see one optional value). */
function firstRun(document: unknown): RunDocument | undefined {
  for (const entry of asArray(asRecord(document)?.["workflow_runs"])) {
    const run = asRecord(entry);
    if (run !== undefined) return run as RunDocument;
  }
  return undefined;
}

function latestRunIdForHead(
  repo: string,
  run: RunDocument,
): { ok: true; id?: number } | { ok: false; error: string } {
  if (run.head_sha === undefined || run.head_sha === "") return { ok: true };
  const listing = readJson([
    "api",
    `repos/${repo}/actions/workflows/${CI_WORKFLOW_FILE}/runs?head_sha=${run.head_sha}&per_page=1`,
  ]);
  if (!listing.ok) return { ok: false, error: listing.error };
  const newest = firstRun(listing.value);
  if (newest?.id === undefined) return { ok: true };
  return { ok: true, id: newest.id };
}

/** Reruns the failed jobs, falling back to a whole-run rerun when GitHub refuses. */
function rerun(repo: string, runId: number): { ok: boolean; detail: string } {
  const targeted = runGh(["run", "rerun", String(runId), "--failed", "--repo", repo]);
  if (targeted.ok) return { ok: true, detail: "rerun --failed" };
  const whole = runGh(["run", "rerun", String(runId), "--repo", repo]);
  return {
    ok: whole.ok,
    detail: whole.ok
      ? "whole-run rerun (job-level rerun refused)"
      : `rerun refused: ${(whole.stderr.trim() || targeted.stderr.trim()).slice(0, 500)}`,
  };
}

function classify(repo: string, runId: number): { ok: boolean; retried: boolean } {
  const runDoc = readJson(["api", `repos/${repo}/actions/runs/${String(runId)}`]);
  if (!runDoc.ok) {
    log(`run ${String(runId)}: cannot decide — run unreadable (${runDoc.error})`);
    return { ok: false, retried: false };
  }
  const run = asRecord(runDoc.value) as RunDocument | undefined;
  if (run === undefined) {
    log(`run ${String(runId)}: cannot decide — run document is not an object`);
    return { ok: false, retried: false };
  }
  const jobsDoc = readJson([
    "api",
    `repos/${repo}/actions/runs/${String(runId)}/jobs?per_page=100`,
  ]);
  if (!jobsDoc.ok) {
    log(`run ${String(runId)}: cannot decide — jobs unreadable (${jobsDoc.error})`);
    return { ok: false, retried: false };
  }
  const latest = latestRunIdForHead(repo, run);
  if (!latest.ok) {
    log(`run ${String(runId)}: cannot decide — head runs unreadable (${latest.error})`);
    return { ok: false, retried: false };
  }

  const decision = decideRetry({
    run: { ...run, id: run.id ?? runId },
    jobs: jobDocuments(jobsDoc.value),
    repo,
    ...(latest.id === undefined ? {} : { latestRunId: latest.id }),
  });

  log(`run ${String(runId)}: ${decision.retry ? "retry" : "no retry"} — ${decision.reason}`);
  if (!decision.retry) return { ok: true, retried: false };

  const result = rerun(repo, runId);
  if (!result.ok) {
    log(`run ${String(runId)}: cannot retry — ${result.detail}`);
    return { ok: false, retried: false };
  }
  log(`run ${String(runId)}: requeued failed jobs (${result.detail})`);
  return { ok: true, retried: true };
}

const DEFAULT_SWEEP_LIMIT = 20;

function sweep(repo: string, limit: number): { ok: boolean } {
  const listing = readJson([
    "api",
    `repos/${repo}/actions/workflows/${CI_WORKFLOW_FILE}/runs?status=failure&per_page=${String(limit)}`,
  ]);
  if (!listing.ok) {
    log(`sweep: cannot decide — failed runs unreadable (${listing.error})`);
    return { ok: false };
  }
  const runs = runDocuments(listing.value);
  log(`sweep: ${String(runs.length)} failed ${CI_WORKFLOW_FILE} run(s) to classify`);
  let ok = true;
  for (const run of runs) {
    if (run.id === undefined) continue;
    const result = classify(repo, run.id);
    ok = ok && result.ok;
  }
  return { ok };
}

function main(argv: readonly string[]): number {
  const repo = requireRepo();
  if (repo === undefined) {
    console.error("ci-auto-retry: REPO (or GITHUB_REPOSITORY) is required");
    return 2;
  }

  if (argv.includes("--sweep")) {
    const limitIndex = argv.indexOf("--limit");
    const parsed = limitIndex === -1 ? DEFAULT_SWEEP_LIMIT : Number(argv[limitIndex + 1]);
    const limit = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : DEFAULT_SWEEP_LIMIT;
    return sweep(repo, limit).ok ? 0 : 2;
  }

  const runIdArg = argv.find((arg) => !arg.startsWith("-"));
  const runId = runIdArg === undefined ? Number.NaN : Number(runIdArg);
  if (!Number.isSafeInteger(runId) || runId <= 0) {
    console.error("usage: npx tsx scripts/ci-auto-retry.ts [run-id] | --sweep [--limit n]");
    return 2;
  }
  return classify(repo, runId).ok ? 0 : 2;
}

/* CLI entrypoint: only when this file is run directly, so the module stays
 * importable by tests without executing a decision. */
const entrypoint = process.argv.at(1);
const isEntrypoint =
  entrypoint !== undefined &&
  (entrypoint.endsWith("ci-auto-retry.ts") || entrypoint.endsWith("ci-auto-retry.js"));
if (isEntrypoint) process.exitCode = main(process.argv.slice(2));
