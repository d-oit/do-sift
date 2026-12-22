/**
 * Capacity-flake auto-retry tests (issue #311).
 *
 * Two layers, both hermetic: `decideRetry` is pure and proved from fixtures
 * shaped like the measured runs, and the CLI is replayed against a stubbed
 * `gh` on PATH so the rerun (and its absence) is asserted on the actual
 * commands issued, never on the script's own wording.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CI_WORKFLOW_FILE,
  decideRetry,
  GATE_JOB,
  type JobDocument,
  MAX_RETRIES,
  type RunDocument,
} from "../ci-auto-retry.js";

const REPO = "d-oit/do-sift";
const RUN_ID = 49843973676;
const HEAD_SHA = "1c9d1706590760178718b7c2b3d5d0aed7c32a70";
const TSX_CLI = join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs");

function run(overrides: Partial<RunDocument> = {}): RunDocument {
  return {
    id: RUN_ID,
    status: "completed",
    conclusion: "failure",
    event: "pull_request",
    head_branch: "dependabot/npm_and_yarn/semver-7.8.6",
    head_sha: HEAD_SHA,
    run_attempt: 1,
    repository: { full_name: REPO },
    head_repository: { full_name: REPO },
    ...overrides,
  };
}

/** The green jobs common to every measured run. */
function greenJobs(): JobDocument[] {
  return [
    {
      name: "container (build + smoke)",
      conclusion: "success",
      run_attempt: 1,
      steps: [null, null],
    },
    {
      name: "analytics (ubuntu-latest, node 26)",
      conclusion: "success",
      run_attempt: 1,
      steps: [null],
    },
    { name: "check (linux, node 26)", conclusion: "success", run_attempt: 1, steps: [null] },
    { name: "check (windows, build + fast)", conclusion: "success", run_attempt: 1, steps: [null] },
  ];
}

/** Run 49843973676: the capacity signature. */
function capacityJobs(): JobDocument[] {
  return [
    ...greenJobs(),
    { name: "check (macos, fast + analytics)", conclusion: "cancelled", run_attempt: 1, steps: [] },
    { name: GATE_JOB, conclusion: "failure", run_attempt: 1, steps: [null, null, null] },
  ];
}

/**
 * Run 51141994504 attempt 4: the same signature after three retries. GitHub
 * re-ran every job, so the green jobs carry the run attempt too (measured:
 * `check (linux, node 26) | attempt=4 | success | steps=16`).
 */
function retriedCapacityJobs(attempt: number): JobDocument[] {
  return capacityJobs().map((job) => ({ ...job, run_attempt: attempt }));
}

describe("decideRetry", () => {
  it("retries the measured capacity-cancel signature (run 49843973676)", () => {
    const decision = decideRetry({ run: run(), jobs: capacityJobs(), repo: REPO });
    expect(decision.retry).toBe(true);
    expect(decision.reason).toContain("capacity-cancelled");
    expect(decision.reason).toContain("check (macos, fast + analytics)");
  });

  it("never retries a genuinely failed job (run 49897043317)", () => {
    const jobs = capacityJobs().map((job) =>
      job.name === "container (build + smoke)" ? { ...job, conclusion: "failure" } : job,
    );
    const decision = decideRetry({
      run: run({ event: "push", head_branch: "main" }),
      jobs,
      repo: REPO,
    });
    expect(decision.retry).toBe(false);
    expect(decision.reason).toContain("container (build + smoke)");
    expect(decision.reason).toContain("genuine failure");
  });

  it("never retries a superseded run (run 49814432807: linux cancelled with executed steps)", () => {
    const jobs = capacityJobs().map((job) =>
      job.name === "check (linux, node 26)"
        ? { ...job, conclusion: "cancelled", steps: Array.from({ length: 14 }, () => null) }
        : job,
    );
    // The run-level conclusion is already `cancelled` in the measured data.
    const cancelledRun = decideRetry({ run: run({ conclusion: "cancelled" }), jobs, repo: REPO });
    expect(cancelledRun.retry).toBe(false);
    expect(cancelledRun.reason).toContain("not failure");

    // Even as `failure`, the superseded shape does not qualify.
    const asFailure = decideRetry({ run: run(), jobs, repo: REPO });
    expect(asFailure.retry).toBe(false);
    expect(asFailure.reason).toContain("check (linux, node 26)");
  });

  it("never retries a macOS cancellation after steps executed", () => {
    const jobs = capacityJobs().map((job) =>
      job.name === "check (macos, fast + analytics)" ? { ...job, steps: [null, null, null] } : job,
    );
    const decision = decideRetry({ run: run(), jobs, repo: REPO });
    expect(decision.retry).toBe(false);
    expect(decision.reason).toContain("did not fail before its first step");
  });

  it("refuses a fork head", () => {
    const decision = decideRetry({
      run: run({ head_repository: { full_name: "someone/do-sift" } }),
      jobs: capacityJobs(),
      repo: REPO,
    });
    expect(decision.retry).toBe(false);
    expect(decision.reason).toContain("fork heads are never retried");
  });

  it("refuses a run of another repository", () => {
    const decision = decideRetry({
      run: run({ repository: { full_name: "other/repo" } }),
      jobs: capacityJobs(),
      repo: REPO,
    });
    expect(decision.retry).toBe(false);
    expect(decision.reason).toContain("not d-oit/do-sift");
  });

  it("retries a capacity cancellation that already consumed earlier retries (run 51141994504)", () => {
    // Attempt 4 of a run whose runner was never acquired on attempts 1-3
    // either: the bound must outlast the capacity window, not one attempt.
    const decision = decideRetry({
      run: run({ run_attempt: 4 }),
      jobs: retriedCapacityJobs(4),
      repo: REPO,
    });
    expect(decision.retry).toBe(true);
    expect(decision.reason).toContain("capacity-cancelled");
  });

  it("still refuses a genuine failure on a later attempt", () => {
    const jobs = retriedCapacityJobs(4).map((job) =>
      job.name === "check (linux, node 26)" ? { ...job, conclusion: "failure" } : job,
    );
    const decision = decideRetry({ run: run({ run_attempt: 4 }), jobs, repo: REPO });
    expect(decision.retry).toBe(false);
    expect(decision.reason).toContain("check (linux, node 26)");
  });

  it("refuses past the retry ceiling at run and job level", () => {
    const terminal = MAX_RETRIES + 1;
    const ceilingRun = decideRetry({
      run: run({ run_attempt: terminal }),
      jobs: retriedCapacityJobs(terminal),
      repo: REPO,
    });
    expect(ceilingRun.retry).toBe(false);
    expect(ceilingRun.reason).toContain("already retried");

    const jobs = capacityJobs().map((job) =>
      job.name === "check (macos, fast + analytics)" ? { ...job, run_attempt: terminal } : job,
    );
    const ceilingJob = decideRetry({ run: run(), jobs, repo: REPO });
    expect(ceilingJob.retry).toBe(false);
    expect(ceilingJob.reason).toContain("already retried");
  });

  it("accepts the last attempt below the ceiling", () => {
    const decision = decideRetry({
      run: run({ run_attempt: MAX_RETRIES }),
      jobs: retriedCapacityJobs(MAX_RETRIES),
      repo: REPO,
    });
    expect(decision.retry).toBe(true);
  });

  it("refuses a run superseded for the same head", () => {
    const decision = decideRetry({
      run: run(),
      jobs: capacityJobs(),
      repo: REPO,
      latestRunId: RUN_ID + 1,
    });
    expect(decision.retry).toBe(false);
    expect(decision.reason).toContain("superseded by run");
  });

  it("refuses a green run and out-of-scope events", () => {
    const green = capacityJobs().map((job) => ({ ...job, conclusion: "success" }));
    expect(decideRetry({ run: run(), jobs: green, repo: REPO }).retry).toBe(false);

    const mergeGroup = decideRetry({
      run: run({ event: "merge_group", head_branch: null }),
      jobs: capacityJobs(),
      repo: REPO,
    });
    expect(mergeGroup.retry).toBe(false);
    expect(mergeGroup.reason).toContain("merge_group");

    const previewBranch = decideRetry({
      run: run({ event: "push", head_branch: "feature-x" }),
      jobs: capacityJobs(),
      repo: REPO,
    });
    expect(previewBranch.retry).toBe(false);
    expect(previewBranch.reason).toContain("feature-x");
  });

  it("accepts a push-to-main run with the same signature", () => {
    const decision = decideRetry({
      run: run({ event: "push", head_branch: "main" }),
      jobs: capacityJobs(),
      repo: REPO,
    });
    expect(decision.retry).toBe(true);
  });
});

interface Stub {
  readonly env: NodeJS.ProcessEnv;
  readonly log: string;
  calls(): string[];
}

/**
 * A stubbed `gh` on PATH: each `route` is a glob over the joined arguments and
 * the file whose contents `gh` prints. Unrouted calls exit 4 and are recorded,
 * which is how the unreadable-API case is driven.
 */
function stubGh(routes: ReadonlyArray<readonly [string, unknown]>): Stub {
  const dir = mkdtempSync(join(tmpdir(), "ci-auto-retry-"));
  const log = join(dir, "calls.log");
  const routeLines: string[] = [];
  routes.forEach(([pattern, body], index) => {
    const file = join(dir, `body-${String(index)}.json`);
    writeFileSync(file, JSON.stringify(body));
    routeLines.push(`${pattern}|${file}`);
  });
  const routesFile = join(dir, "routes");
  writeFileSync(routesFile, `${routeLines.join("\n")}\n`);
  writeFileSync(log, "");

  const ghPath = join(dir, "gh");
  writeFileSync(
    ghPath,
    [
      "#!/usr/bin/env bash",
      "set -u",
      'printf "%s\\n" "$*" >> "${GH_STUB_LOG}"',
      "while IFS= read -r line; do",
      '  [[ -z "${line}" ]] && continue',
      '  want="${line%%|*}"',
      '  file="${line#*|}"',
      '  if [[ "$*" == ${want} ]]; then cat "${file}"; exit 0; fi',
      'done < "${GH_STUB_ROUTES}"',
      'echo "stub gh: no route for $*" >&2',
      "exit 4",
      "",
    ].join("\n"),
  );
  chmodSync(ghPath, 0o755);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${dir}:${process.env["PATH"] ?? ""}`,
    REPO,
    GH_STUB_LOG: log,
    GH_STUB_ROUTES: routesFile,
  };
  return {
    env,
    log,
    calls: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line !== ""),
  };
}

function cli(stub: Stub, args: readonly string[]): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [TSX_CLI, "scripts/ci-auto-retry.ts", ...args], {
    cwd: process.cwd(),
    env: stub.env,
    encoding: "utf8",
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function runBody(overrides: Partial<RunDocument> = {}): Record<string, unknown> {
  return { ...run(overrides) } as Record<string, unknown>;
}

function headListing(id = RUN_ID): Record<string, unknown> {
  return { workflow_runs: [{ id }] };
}

describe.skipIf(process.platform === "win32")("ci-auto-retry CLI", () => {
  it("requeues the failed jobs of a capacity-cancelled run", () => {
    const stub = stubGh([
      [`api repos/${REPO}/actions/runs/${String(RUN_ID)}`, runBody()],
      [
        `api repos/${REPO}/actions/runs/${String(RUN_ID)}/jobs?per_page=100`,
        { jobs: capacityJobs() },
      ],
      [
        `api repos/${REPO}/actions/workflows/${CI_WORKFLOW_FILE}/runs?head_sha=${HEAD_SHA}&per_page=1`,
        headListing(),
      ],
      [`run rerun ${String(RUN_ID)} --failed --repo ${REPO}`, { ok: true }],
    ]);

    const result = cli(stub, [String(RUN_ID)]);

    expect(result.status).toBe(0);
    expect(result.output).toContain("retry —");
    expect(stub.calls()).toContain(`run rerun ${String(RUN_ID)} --failed --repo ${REPO}`);
    expect(result.output).toContain("requeued failed jobs");
  });

  it("never reruns a run with a genuinely failed job", () => {
    const jobs = capacityJobs().map((job) =>
      job.name === "container (build + smoke)" ? { ...job, conclusion: "failure" } : job,
    );
    const stub = stubGh([
      [`api repos/${REPO}/actions/runs/${String(RUN_ID)}`, runBody()],
      [`api repos/${REPO}/actions/runs/${String(RUN_ID)}/jobs?per_page=100`, { jobs }],
      [
        `api repos/${REPO}/actions/workflows/${CI_WORKFLOW_FILE}/runs?head_sha=${HEAD_SHA}&per_page=1`,
        headListing(),
      ],
    ]);

    const result = cli(stub, [String(RUN_ID)]);

    expect(result.status).toBe(0);
    expect(result.output).toContain("no retry —");
    expect(stub.calls().some((call) => call.startsWith("run rerun"))).toBe(false);
  });

  it("fails closed when the run cannot be read", () => {
    const stub = stubGh([]);
    const result = cli(stub, [String(RUN_ID)]);
    expect(result.status).toBe(2);
    expect(result.output).toContain("cannot decide");
    expect(stub.calls().some((call) => call.startsWith("run rerun"))).toBe(false);
  });

  it("fails closed when the head-run listing is unreadable", () => {
    const stub = stubGh([
      [`api repos/${REPO}/actions/runs/${String(RUN_ID)}`, runBody()],
      [
        `api repos/${REPO}/actions/runs/${String(RUN_ID)}/jobs?per_page=100`,
        { jobs: capacityJobs() },
      ],
    ]);
    const result = cli(stub, [String(RUN_ID)]);
    expect(result.status).toBe(2);
    expect(result.output).toContain("head runs unreadable");
  });

  it("falls back to a whole-run rerun when the job-level rerun is refused", () => {
    const stub = stubGh([
      [`api repos/${REPO}/actions/runs/${String(RUN_ID)}`, runBody()],
      [
        `api repos/${REPO}/actions/runs/${String(RUN_ID)}/jobs?per_page=100`,
        { jobs: capacityJobs() },
      ],
      [
        `api repos/${REPO}/actions/workflows/${CI_WORKFLOW_FILE}/runs?head_sha=${HEAD_SHA}&per_page=1`,
        headListing(),
      ],
      [`run rerun ${String(RUN_ID)} --repo ${REPO}`, { ok: true }],
    ]);

    const result = cli(stub, [String(RUN_ID)]);

    expect(result.status).toBe(0);
    expect(stub.calls()).toContain(`run rerun ${String(RUN_ID)} --failed --repo ${REPO}`);
    expect(stub.calls()).toContain(`run rerun ${String(RUN_ID)} --repo ${REPO}`);
  });

  it("sweeps recent failed runs and reruns only the qualifying one", () => {
    const otherRun = RUN_ID + 7;
    const otherSha = "b56066d457fb03703a665210f52d85edf91f2887";
    const failedJobs = capacityJobs().map((job) =>
      job.name === GATE_JOB ? { ...job, conclusion: "failure" } : job,
    );
    const genuineFailureJobs = failedJobs.map((job) =>
      job.name === "analytics (ubuntu-latest, node 26)" ? { ...job, conclusion: "failure" } : job,
    );
    const stub = stubGh([
      [
        `api repos/${REPO}/actions/workflows/${CI_WORKFLOW_FILE}/runs?status=failure&per_page=20`,
        {
          workflow_runs: [
            runBody(),
            runBody({ id: otherRun, head_sha: otherSha, head_branch: "types-02-node26-floor" }),
          ],
        },
      ],
      [`api repos/${REPO}/actions/runs/${String(RUN_ID)}`, runBody()],
      [`api repos/${REPO}/actions/runs/${String(RUN_ID)}/jobs?per_page=100`, { jobs: failedJobs }],
      [
        `api repos/${REPO}/actions/workflows/${CI_WORKFLOW_FILE}/runs?head_sha=${HEAD_SHA}&per_page=1`,
        headListing(),
      ],
      [
        `api repos/${REPO}/actions/runs/${String(otherRun)}`,
        runBody({ id: otherRun, head_sha: otherSha }),
      ],
      [
        `api repos/${REPO}/actions/runs/${String(otherRun)}/jobs?per_page=100`,
        { jobs: genuineFailureJobs },
      ],
      [
        `api repos/${REPO}/actions/workflows/${CI_WORKFLOW_FILE}/runs?head_sha=${otherSha}&per_page=1`,
        headListing(otherRun),
      ],
      [`run rerun ${String(RUN_ID)} --failed --repo ${REPO}`, { ok: true }],
    ]);

    const result = cli(stub, ["--sweep"]);

    expect(result.status).toBe(0);
    const reruns = stub.calls().filter((call) => call.startsWith("run rerun"));
    expect(reruns).toEqual([`run rerun ${String(RUN_ID)} --failed --repo ${REPO}`]);
  });

  it("rejects a malformed invocation without touching the API", () => {
    const stub = stubGh([]);
    const result = cli(stub, []);
    expect(result.status).toBe(2);
    expect(stub.calls()).toEqual([]);
  });
});

describe("ci-auto-retry workflow wiring", () => {
  const workflowPath = join(process.cwd(), ".github/workflows/ci-auto-retry.yml");
  const text = existsSync(workflowPath) ? readFileSync(workflowPath, "utf8") : "";

  it("runs on the CI workflow's completion and on a schedule sweep", () => {
    expect(text).not.toBe("");
    expect(text).toContain("workflow_run:");
    expect(text).toContain("workflows: [ci]");
    expect(text).toContain("types: [completed]");
    expect(text).toContain("schedule:");
    expect(text).toContain("cron:");
  });

  it("carries actions: write and nothing broader", () => {
    expect(text).toContain("actions: write");
    expect(text).toContain("contents: read");
    expect(text).not.toContain("pull_request_target");
    expect(text).not.toContain(": write-all");
  });

  it("delegates the decision to the script instead of inline shell", () => {
    expect(text).toContain("scripts/ci-auto-retry.ts");
    // The prose may name the manual recovery a human used; no step may run it.
    expect(text).not.toMatch(/^\s*run:\s*.*gh run/m);
  });
});
