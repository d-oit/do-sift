/**
 * Advisory CI failure summary (#222).
 *
 * Reads a captured failing step's output (CI: `verify-output.log` from the
 * verify step; locally: any log path), sanitizes it, classifies it with the
 * plan-075 classifier, and renders an advisory markdown block suitable for
 * `$GITHUB_STEP_SUMMARY`. This is a suggestion, never a verdict: the
 * classification is keyword-based and every result carries `advisory: true`
 * (docs/ci-failure-triage.md). Hermetic: no network, no secrets — credential-
 * looking assignments are redacted before anything is emitted.
 */
import { readFileSync } from "node:fs";
import { classifyFailure } from "./ci-diagnostics.js";

export interface SummaryInput {
  /** Workflow job name (or id) that failed. */
  job: string;
  /** Step name (or id) that failed. */
  step: string;
  exitCode?: number | undefined;
  /** Raw captured output of the failing step, if any. */
  log?: string | undefined;
}

/**
 * `key=value` / `key: value` assignments and `--key value` CLI flags whose
 * key looks like a credential are redacted to `***`. Applied per line before
 * the excerpt is emitted anywhere.
 */
const SECRET_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  {
    // Redact through end of line: `Authorization: Bearer <tok>` must not
    // survive as `Authorization: Bearer` (review finding, PR #232).
    pattern: /((?:--?)?(?:api[-_]?key|token|secret|password|authorization)\S*\s*[=:]\s*).*/gi,
    replacement: "$1***",
  },
  {
    // CLI-flag form (`--api-key <value>`), also to end of line.
    pattern: /((?:--?)?(?:api[-_]?key|token|secret|password|authorization))\s+.*/gi,
    replacement: "$1 ***",
  },
];

export function sanitizeLog(raw: string, tailLines = 40, maxChars = 4000): string {
  const redacted = raw.split(/\r?\n/).map((line) => {
    let out = line;
    for (const { pattern, replacement } of SECRET_PATTERNS) out = out.replace(pattern, replacement);
    return out;
  });
  const tail = redacted.slice(-tailLines).join("\n");
  return tail.length > maxChars ? tail.slice(-maxChars) : tail;
}

export function summarizeFailure(input: SummaryInput): string {
  const raw = input.log;
  const rawLog = raw !== undefined && raw.trim() !== "" ? raw : undefined;
  const excerpt = rawLog === undefined ? "" : sanitizeLog(rawLog);
  const classification = classifyFailure({
    job: input.job,
    step: input.step,
    exitCode: input.exitCode ?? 1,
    stderr: excerpt,
  });
  const lines = [
    "### Advisory failure classification",
    "",
    "Suggestion, never a verdict: keyword-based, may mislabel unusual failures",
    "(docs/ci-failure-triage.md).",
    "",
    `- **category:** \`${classification.category}\` (advisory: true)`,
    `- **suggestion:** ${classification.suggestion}`,
  ];
  if (classification.evidence !== undefined) {
    lines.push(`- **evidence:** \`${classification.evidence.slice(0, 160)}\``);
  }
  if (rawLog === undefined)
    lines.push("", "_no step output was captured; classified from the step name only_");
  return lines.join("\n") + "\n";
}

function main(): void {
  // Plain function declaration on purpose: an arrow of the shape
  // `const f = (...): A | B => {` reads as a shell subshell-assignment +
  // pipe to Codacy's shell detector (SC2046-style annotation, PR #232).
  function value(name: string): string | undefined {
    const i = process.argv.indexOf("--" + name);
    return i !== -1 ? process.argv[i + 1] : undefined;
  }
  const job = value("job") ?? "unknown-job";
  const step = value("step") ?? "unknown-step";
  const logPath = value("log");
  const exitCodeArg = value("exit-code");
  const exitCode =
    exitCodeArg !== undefined && /^\d+$/u.test(exitCodeArg) ? Number(exitCodeArg) : 1;
  let log: string | undefined;
  if (logPath !== undefined) {
    try {
      log = readFileSync(logPath, "utf8");
    } catch {
      log = undefined; // a missing log is not a summary failure
    }
  }
  process.stdout.write(summarizeFailure({ job, step, exitCode, log }));
}

/* CLI entrypoint: only when run directly, so tests can import the pure
 * functions without stdout writes. */
const isEntrypoint =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("ci-summary.ts") || process.argv[1].endsWith("ci-summary.js"));
if (isEntrypoint) main();
