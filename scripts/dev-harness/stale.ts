/**
 * Status verdicts with staleness (DSH-07, plan 010, set freshness).
 *
 * A green receipt is "stale" when the set fingerprint recorded with it differs
 * from the current working tree — a receipt that does not cover the current tree
 * is not a receipt for the current tree.
 *
 * Schema compatibility contract:
 * - Current receipt schema version is 1.
 * - Valid schema version 1 receipts with matching fingerprints return "green".
 * - Receipts without stored fingerprints (pre-DSH-07) stay green for backward compatibility.
 * - Valid receipts with mismatched fingerprints return "stale".
 * - Malformed receipts, missing receipts, or receipts with unknown schema versions
 *   never pass as green (they yield "red" or "missing").
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { SENSOR_DEFS, sensorNamesForSet, resolveSensor, type SensorDef } from "./sensors.js";
import { EvidenceReport, type SensorStatus } from "./schemas.js";

export type StatusVerdict = "green" | "red" | "stale" | "missing";

export interface LastReceipt {
  status: SensorStatus;
  workspaceSha256?: string | undefined;
  schemaVersion?: number | undefined;
}

/**
 * Determine status verdict given the last recorded receipt and the current set fingerprint.
 *
 * Migration/Compatibility Contract:
 * 1. Missing receipt => "missing".
 * 2. Non-pass status => "red".
 * 3. Schema version missing or != 1 => "red" (unknown version fail-safe).
 * 4. Stored fingerprint mismatched => "stale".
 * 5. Matching or unjudgeable (pre-fingerprint) fingerprint on pass receipt => "green".
 */
export function statusVerdict(
  last: LastReceipt | undefined,
  currentFingerprint: string | undefined,
): StatusVerdict {
  if (last === undefined) return "missing";
  if (last.status !== "pass") return "red";
  if (last.schemaVersion !== undefined && last.schemaVersion !== 1) return "red";

  const { workspaceSha256 } = last;
  if (
    workspaceSha256 !== undefined &&
    currentFingerprint !== undefined &&
    workspaceSha256 !== currentFingerprint
  ) {
    return "stale";
  }
  return "green";
}

/** Excluded directory patterns for workspace fingerprinting. */
const EXCLUDED_DIRS = new Set([
  ".do-harness",
  "node_modules",
  ".git",
  "dist",
  "coverage",
  "test-results",
  "playwright-report",
  ".fastembed_cache",
  ".hf-cache",
  ".spikes",
]);

/**
 * Check whether a relative file path is a relevant input for a given sensor name.
 */
export function isSensorInput(sensorName: string, relPath: string): boolean {
  const norm = relPath.split("\\").join("/");
  if (norm.startsWith(".do-harness/") || norm === ".do-harness") return false;

  switch (sensorName) {
    case "format": {
      if (
        norm === ".prettierrc.json" ||
        norm === ".prettierignore" ||
        norm === ".gitignore" ||
        norm === "package.json"
      ) {
        return true;
      }
      // Exclude set-specific subtrees/files that have dedicated sensors
      if (
        norm.startsWith("evals/") ||
        norm.startsWith("migrations/") ||
        norm.startsWith(".agents/skills/")
      ) {
        return false;
      }
      return /\.(?:[tj]sx?|mjs|cjs|json|md|ya?ml|css|scss|html)$/u.test(norm);
    }
    case "lint": {
      if (norm === "eslint.config.mjs" || norm === ".gitignore" || norm === "package.json") {
        return true;
      }
      if (
        norm.startsWith("evals/") ||
        norm.startsWith("migrations/") ||
        norm.startsWith(".agents/skills/")
      ) {
        return false;
      }
      return /\.(?:[tj]sx?|mjs|cjs)$/u.test(norm);
    }
    case "build":
    case "typecheck": {
      if (
        norm === "tsconfig.json" ||
        norm === "tsconfig.base.json" ||
        norm === "tsconfig.build.json" ||
        norm === "package.json" ||
        norm === "package-lock.json"
      ) {
        return true;
      }
      if (
        norm.startsWith("evals/") ||
        norm.startsWith("migrations/") ||
        norm.startsWith(".agents/skills/")
      ) {
        return false;
      }
      return /\.(?:[tj]sx?|mjs|cjs)$/u.test(norm);
    }
    case "policy": {
      return (
        norm === "scripts/policy.ts" ||
        norm === "plans/invariants.json" ||
        norm === "AGENTS.md" ||
        norm === "package.json" ||
        norm === "package-lock.json"
      );
    }
    case "staged-ts-size": {
      return norm === "scripts/staged-ts-size-check.ts";
    }
    case "tenant-scope": {
      return (
        norm === "scripts/tenant-scope-check.ts" ||
        norm === "scripts/tenant-scope.ts" ||
        norm === "scripts/tenant-scope-manifest.ts" ||
        norm === "package.json" ||
        norm === "package-lock.json" ||
        norm === "tsconfig.json" ||
        norm === "tsconfig.base.json" ||
        /^(?:packages|apps)\/[^/]+\/package\.json$/u.test(norm) ||
        /^(?:packages\/(?:storage|server|contracts)\/src|apps\/(?:cli|mcp)\/src|packages\/(?:storage|server)\/test|apps\/cli\/test|tests\/security|scripts\/test)\/.*\.(?:[tj]sx?)$/u.test(
          norm,
        )
      );
    }
    case "guardrails": {
      // The Rego sync gate plus the TypeScript policy floor: its CLI + pure
      // comparison, the policy source it validates, and the export.
      return (
        norm === "scripts/guardrails-check.ts" ||
        norm.startsWith("scripts/guardrails/") ||
        norm === "packages/contracts/src/guardrails.json" ||
        norm === "packages/contracts/src/guardrails.ts" ||
        norm === "packages/contracts/src/sitepolicy.ts" ||
        norm === "policies/guardrails.rego" ||
        norm === "package.json"
      );
    }
    case "skills": {
      return norm === "scripts/skills-check.ts" || norm.startsWith(".agents/skills/");
    }
    case "governance": {
      return (
        norm === "docs/github-hardening.md" ||
        norm === ".github/CODEOWNERS" ||
        norm === "scripts/codeowners-check.ts" ||
        norm.startsWith("scripts/governance/") ||
        norm === "scripts/check.ts" ||
        norm === "package.json"
      );
    }
    case "links": {
      // The link sensor depends on the scanner itself and on every document
      // whose links (or headings) it resolves.
      return (
        norm === "scripts/markdown-links.ts" ||
        norm.startsWith("scripts/docs/") ||
        norm === "package.json" ||
        /\.(?:md|txt)$/u.test(norm)
      );
    }
    case "tests": {
      if (
        norm === "vitest.config.ts" ||
        norm === "package.json" ||
        norm === "package-lock.json" ||
        // harness-config.test.ts parses this file, so a TOML-only edit must
        // invalidate the sets that run the tests sensor.
        norm === "do-harness.toml" ||
        norm.startsWith(".github/workflows/")
      ) {
        return true;
      }
      return (
        /\.(?:test|spec)\.[tj]sx?$/u.test(norm) ||
        norm.startsWith("tests/") ||
        norm.includes("/test/")
      );
    }
    case "evals": {
      return norm === "scripts/eval.ts" || norm.startsWith("evals/");
    }
    case "deps": {
      // The dependency gate reads the lockfile and the manifests, nothing
      // else. Without this case the default below would claim every file and
      // make the feedback set invalidate on unrelated edits.
      return (
        norm === "package-lock.json" ||
        norm === "scripts/deps-check.ts" ||
        /(^|\/)package\.json$/u.test(norm)
      );
    }
    case "release-preflight": {
      return (
        norm === "VERSION" ||
        norm === "scripts/release-preflight.ts" ||
        norm === "scripts/check-release-preflight.sh" ||
        norm === "CHANGELOG.md" ||
        norm === "package.json"
      );
    }
    case "release": {
      return (
        norm === "scripts/release-check.ts" ||
        norm === "scripts/release-preflight.ts" ||
        norm === "scripts/check-release-preflight.sh" ||
        norm === "scripts/release-manager.sh" ||
        norm === "scripts/release-notes.sh" ||
        norm === "VERSION" ||
        norm === "CHANGELOG.md" ||
        norm === "README.md" ||
        norm.startsWith("migrations/") ||
        norm === "package.json" ||
        norm === "package-lock.json"
      );
    }
    default: {
      return true;
    }
  }
}

function getGitFileList(repoRoot: string): string[] | undefined {
  const resTracked = spawnSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "utf8" });
  const resOthers = spawnSync("git", ["ls-files", "--others", "--exclude-standard", "-z"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (resTracked.status !== 0 || resOthers.status !== 0) return undefined;
  const tracked = resTracked.stdout ? resTracked.stdout.split("\0") : [];
  const others = resOthers.stdout ? resOthers.stdout.split("\0") : [];
  return [...tracked, ...others].filter((p) => p.length > 0);
}

function scanFilesRecursively(dir: string, baseDir: string, results: string[]): void {
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (EXCLUDED_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      scanFilesRecursively(full, baseDir, results);
    } else if (st.isFile()) {
      const rel = relative(baseDir, full).split("\\").join("/");
      results.push(rel);
    }
  }
}

function stagedTypeScriptAdditionFingerprint(repoRoot: string): string {
  const result = spawnSync("git", ["diff", "--cached", "--numstat", "--diff-filter=A", "-z"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (result.error || result.status !== 0) {
    return `unavailable:${result.error?.message ?? result.stderr.trim()}`;
  }

  const inputs: string[] = [];
  for (const entry of result.stdout.split("\0")) {
    if (!entry) continue;

    const addedTab = entry.indexOf("\t");
    const deletedTab = entry.indexOf("\t", addedTab + 1);
    if (addedTab < 0 || deletedTab < 0) {
      inputs.push(`unparsed:${entry}`);
      continue;
    }

    const addedText = entry.slice(0, addedTab);
    const path = entry.slice(deletedTab + 1);
    if (path.endsWith(".ts") && addedText !== "-") {
      inputs.push(`${path}\0${addedText}`);
    }
  }
  return inputs.sort().join("\0");
}

/**
 * Calculate a deterministic set fingerprint for a given signal set.
 *
 * Factors in:
 * - Schema version (1) and signal set name
 * - Sensor identities (names and arguments)
 * - Relevant input file content (sorted path order, normalized LF line endings)
 * Excludes generated outputs like `.do-harness/`.
 */
export function computeSetFingerprint(
  setName: string,
  repoRoot: string,
  registry: readonly SensorDef[] = SENSOR_DEFS,
): string | undefined {
  let names: string[];
  try {
    names = sensorNamesForSet(setName, registry);
  } catch {
    return undefined;
  }

  const sensorDefs = names.map((n) => resolveSensor(n, registry));
  let candidateFiles = getGitFileList(repoRoot);
  if (candidateFiles === undefined) {
    const list: string[] = [];
    scanFilesRecursively(repoRoot, repoRoot, list);
    candidateFiles = list;
  }

  // Filter candidates relevant to at least one sensor in the set
  const relevantFiles = new Set<string>();
  for (const relPath of candidateFiles) {
    const posixPath = relPath.split("\\").join("/");
    if (sensorDefs.some((def) => isSensorInput(def.name, posixPath))) {
      relevantFiles.add(posixPath);
    }
  }

  const sortedPaths = [...relevantFiles].sort();
  const hash = createHash("sha256");

  // Include set definition metadata
  hash.update(`schemaVersion:1\0set:${setName}\0`);
  for (const def of sensorDefs) {
    hash.update(`sensor:${def.name}\0args:${def.args.join(" ")}\0`);

    if (def.name === "staged-ts-size") {
      hash.update(`staged-ts-size:inputs:${stagedTypeScriptAdditionFingerprint(repoRoot)}\0`);
      hash.update(`staged-ts-size:max-lines:${process.env.DO_SIFT_MAX_NEW_TS_LINES ?? "300"}\0`);
    }
  }

  // Include relevant file contents
  for (const relPath of sortedPaths) {
    hash.update(`${relPath}\0`);
    try {
      const content = readFileSync(join(repoRoot, relPath), "utf8");
      const normalized = content.replace(/\r\n/g, "\n");
      hash.update(normalized);
    } catch {
      hash.update("missing");
    }
  }

  return hash.digest("hex");
}

/**
 * Parse an existing receipt file (callers check presence first) and validate
 * it. Returns the report, or undefined if it is unreadable, invalid or of an
 * unknown schema version.
 */
export function parseEvidenceReceipt(filePath: string): EvidenceReport | undefined {
  try {
    const raw = readFileSync(filePath, "utf8");
    const json = JSON.parse(raw);
    const parsed = EvidenceReport.safeParse(json);
    if (!parsed.success) return undefined;
    return parsed.data;
  } catch {
    return undefined;
  }
}
