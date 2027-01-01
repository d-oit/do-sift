/**
 * CI contract auditor: canonical commands (#180) + aggregate gate (#182).
 *
 * Parses `.github/workflows/ci.yml` with a deliberately small line-based
 * reader — the repo has no YAML dependency, and the file uses only the
 * shapes parsed here (2-space job keys, list-style `needs`, `- run:`
 * steps). The reader fails closed: any shape it does not recognize is
 * simply not matched, so a restructure surfaces as a failing invariant
 * in `scripts/test/ci-contract.test.ts`, never as a silent pass.
 *
 * Invariants enforced:
 * 1. Parity (#180): the linux `check` job invokes the canonical
 *    `npm run verify` entry point plus the CI-only `evals:dashboard`
 *    step, and does not re-spell the stages `verify` already runs;
 *    `check-windows` keeps its explicit build, runs `npm run verify:fast`,
 *    and runs the cross-OS backup suite; `check-macos` runs the fast
 *    verification, the cross-OS backup suite, and the analytics test suite
 *    on one macOS runner. CI and local execution must use the same commands.
 * 2. Gate (#182): a job named `verify-gate` needs exactly the
 *    deterministic job set, every need exists, and it runs under
 *    `if: always()` with per-job result assertions, so a skipped or
 *    renamed job fails the gate instead of disappearing from the
 *    required-check set. The `main` ruleset requires this one stable
 *    context (see docs/github-hardening.md).
 *
 * `parseCiJobs`/`auditCiJobs` are pure; the CLI form
 * (`npx tsx scripts/ci-contract.ts [--file <path>]`) prints a report and
 * exits 1 on any failure. Known limits: YAML anchors/aliases and
 * `needs` given as an inline flow list are not parsed.
 */

import { readFileSync } from "node:fs";

export interface WorkflowJob {
  name?: string;
  if?: string;
  needs: string[];
  runs: string[];
}

export type ParsedJobs = Map<string, WorkflowJob>;

/** The deterministic gate set every merge must have passed. */
export const DETERMINISTIC_JOBS: readonly string[] = [
  "check",
  "analytics",
  "check-windows",
  "container",
  "check-macos",
];

/** The single stable context the `main` ruleset requires. */
export const REQUIRED_JOB_NAME = "verify-gate";

/** The canonical commands CI must invoke (issue #180). */
export const PARITY_REQUIREMENTS = {
  checkJobRuns: ["npm run verify", "npm run evals:dashboard"] as const,
  // Re-spelling these would duplicate `verify`'s stages and let the two
  // surfaces drift apart again.
  checkJobForbids: ["npm run build", "npm run check", "npm run test:coverage"] as const,
  windowsJobRuns: [
    "npm run build",
    "npm run verify:fast",
    "npx vitest run packages/storage/test/backup.test.ts",
  ] as const,
  macosJobRuns: [
    "npm run verify:fast",
    "npx vitest run packages/storage/test/backup.test.ts",
    "npx vitest run packages/analytics/test",
  ] as const,
};

export function parseCiJobs(text: string): ParsedJobs {
  const jobs: ParsedJobs = new Map();
  let inJobs = false;
  let current: { id: string; job: WorkflowJob } | null = null;
  let collectingNeeds = false;

  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const indent = raw.length - raw.trimStart().length;

    if (indent === 0) {
      inJobs = trimmed === "jobs:";
      current = null;
      collectingNeeds = false;
      continue;
    }
    if (!inJobs) continue;

    if (indent === 2) {
      const id = /^([A-Za-z0-9_-]+):\s*$/.exec(trimmed)?.[1];
      if (id !== undefined) {
        const job: WorkflowJob = { needs: [], runs: [] };
        jobs.set(id, job);
        current = { id, job };
      } else {
        current = null;
      }
      collectingNeeds = false;
      continue;
    }
    if (!current) continue;

    if (indent === 4) {
      if (trimmed === "needs:") {
        collectingNeeds = true;
        continue;
      }
      collectingNeeds = false;
      const m = /^(name|if):\s*(.*)$/.exec(trimmed);
      const value = m?.[2]?.trim();
      if (m && value !== undefined && value !== "") {
        if (m[1] === "name") current.job.name = value;
        else current.job.if = value;
      }
      continue;
    }
    if (indent === 6) {
      if (collectingNeeds) {
        const need = /^-\s*([A-Za-z0-9_-]+)\s*$/.exec(trimmed)?.[1];
        if (need !== undefined) current.job.needs.push(need);
        continue;
      }
      const m = /^-\s*run:\s*(.*)$/.exec(trimmed);
      const command = m?.[1]?.trim();
      // Block scalars (`- run: |`) have no single command line to check.
      if (command !== undefined && command !== "" && !/^[|>]/.test(command)) {
        current.job.runs.push(command);
      }
      continue;
    }
    if (indent === 8) {
      // Named-step properties sit at 8: `run:` is a command to capture;
      // step-level `if:`/`name:` are not job-level fields and stay ignored.
      const command = /^run:\s*(.*)$/.exec(trimmed)?.[1]?.trim();
      // Block scalars (`run: |`) have no single command line to check.
      if (command !== undefined && command !== "" && !/^[|>]/.test(command)) {
        current.job.runs.push(command);
      }
      continue;
    }
  }
  return jobs;
}

/**
 * A run line with its pipeline/redirect wrapper stripped, so
 * `npm run verify 2>&1 | tee verify-output.log` canonicalizes to
 * `npm run verify` — while `npm run verify:fast` stays `npm run verify:fast`
 * and must NOT satisfy the plain `verify` requirement (review finding,
 * PR #232: substring matching was too loose).
 */
export function canonicalizeRun(run: string): string {
  const withoutPipeline = run.split("|")[0] ?? "";
  return withoutPipeline
    .split(/\s+/)
    .filter((t) => t !== "2>&1" && t !== "&>1" && t !== "&>" && t !== ">")
    .join(" ")
    .trim();
}

/**
 * Shared "the job exists and runs these commands" invariant. Missing-job
 * labels keep the failure readable; `requires` compare the canonicalized
 * command exactly (the verify step may be wrapped for #222 log capture),
 * so the canonical command is what runs — and a *different* canonical
 * command (e.g. the fast alias) cannot satisfy a stricter one.
 */
function requireJobRuns(
  jobs: ParsedJobs,
  jobId: string,
  cmds: readonly string[],
  failures: string[],
  missingLabel: string,
  failureNote = "",
): void {
  const job = jobs.get(jobId);
  if (job === undefined) {
    failures.push(`missing job "${jobId}" (${missingLabel})`);
    return;
  }
  const canonical = job.runs.map(canonicalizeRun);
  for (const cmd of cmds) {
    if (!canonical.includes(cmd)) {
      failures.push(`${jobId}: must run "${cmd}"${failureNote === "" ? "" : ` ${failureNote}`}`);
    }
  }
}

export function auditCiJobs(jobs: ParsedJobs): string[] {
  const failures: string[] = [];

  const gate = jobs.get(REQUIRED_JOB_NAME);
  if (!gate) {
    failures.push(`missing job "${REQUIRED_JOB_NAME}" (the aggregate gate the ruleset requires)`);
  } else {
    if (gate.name !== REQUIRED_JOB_NAME) {
      failures.push(
        `${REQUIRED_JOB_NAME}: name must be exactly "${REQUIRED_JOB_NAME}" (the required status context), got ${JSON.stringify(gate.name)}`,
      );
    }
    if (gate.if !== "always()") {
      failures.push(
        `${REQUIRED_JOB_NAME}: must run under "if: always()" so a skipped upstream job fails the gate instead of vanishing, got ${JSON.stringify(gate.if)}`,
      );
    }
    const expected = [...DETERMINISTIC_JOBS].sort();
    const actual = [...gate.needs].sort();
    if (actual.length !== expected.length || actual.some((v, i) => v !== expected[i])) {
      failures.push(
        `${REQUIRED_JOB_NAME}: needs must equal the deterministic set [${expected.join(", ")}], got [${actual.join(", ")}]`,
      );
    }
    for (const need of gate.needs) {
      if (!jobs.has(need)) failures.push(`${REQUIRED_JOB_NAME}: needs unknown job "${need}"`);
    }
  }

  requireJobRuns(
    jobs,
    "check",
    PARITY_REQUIREMENTS.checkJobRuns,
    failures,
    "the linux verification job",
    "(issue #180 parity)",
  );
  const check = jobs.get("check");
  if (check !== undefined) {
    const canonical = check.runs.map(canonicalizeRun);
    for (const cmd of PARITY_REQUIREMENTS.checkJobForbids) {
      // Canonical exact match: the raw-string check would be bypassed by the
      // same pipeline wrapper the requires side has to tolerate.
      if (canonical.includes(cmd)) {
        failures.push(
          `check: runs "${cmd}" directly — use the canonical "npm run verify" entry point`,
        );
      }
    }
  }
  requireJobRuns(
    jobs,
    "check-windows",
    PARITY_REQUIREMENTS.windowsJobRuns,
    failures,
    "the windows build job",
  );
  requireJobRuns(
    jobs,
    "check-macos",
    PARITY_REQUIREMENTS.macosJobRuns,
    failures,
    "the macos fast job",
  );

  return failures;
}

export function auditCiYaml(text: string): string[] {
  return auditCiJobs(parseCiJobs(text));
}

function main(): void {
  const fileArgIdx = process.argv.indexOf("--file");
  const fileArg = fileArgIdx !== -1 ? process.argv[fileArgIdx + 1] : undefined;
  const file = fileArg ?? ".github/workflows/ci.yml";
  const failures = auditCiYaml(readFileSync(file, "utf8"));
  if (failures.length === 0) {
    console.log(`ci-contract: PASS — ${REQUIRED_JOB_NAME} gate + canonical commands in ${file}`);
    return;
  }
  console.error(`ci-contract: FAIL — ${file}`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

/* CLI entrypoint: only when this file is run directly, so the module stays
 * importable by tests without executing checks or writing to stdout. */
const isEntrypoint =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("ci-contract.ts") || process.argv[1].endsWith("ci-contract.js"));
if (isEntrypoint) main();
