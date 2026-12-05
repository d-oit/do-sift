/**
 * Dependency freshness sensor (plan 044, DRV-07).
 *
 * Deterministic and **network-free** (INV-006): it reads `package-lock.json`
 * only. Registry data expires, so "is a newer version published" is the
 * weekly review's job (`plans/044`); what belongs in the gate is the part
 * that can be judged offline and would otherwise rot silently:
 *
 * 1. every workspace manifest resolves in the lockfile;
 * 2. no resolved package is flagged deprecated — except the documented
 *    upstream blocks (see KNOWN_DEPRECATED);
 * 3. every `overrides` entry still matches exactly one resolved version, so
 *    a dead override cannot linger.
 *
 * Zero manifests or zero resolved packages is a failure, never a pass
 * (INV-006: a vacuous pass is not a pass).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = process.cwd();

export type LockEntry = {
  version?: string;
  deprecated?: unknown;
  dev?: boolean;
};

export type Lockfile = {
  lockfileVersion?: number;
  packages?: Record<string, LockEntry>;
};

/**
 * Deprecations we cannot fix from inside this repo. Each needs a reason and a
 * tracking reference; the sensor fails if the entry disappears, so the note
 * cannot outlive the problem.
 */
const KNOWN_DEPRECATED: ReadonlyArray<{ name: string; reason: string }> = [
  {
    name: "boolean",
    reason:
      "via onnxruntime-node@1.21.0 → global-agent/roarr; fastembed pins onnxruntime-node " +
      "exactly, so only a fastembed release clears it (plan 044 DRV-06)",
  },
  {
    name: "@anush008/tokenizers",
    reason:
      "archived upstream, replaced by @huggingface/tokenizers; fastembed still depends on it " +
      "(plan 044 DRV-06)",
  },
];

/** Manifests that declare dependencies (root + workspaces). */
export function workspaceManifests(dir: string): string[] {
  const out: string[] = [join(dir, "package.json")];
  const walk = (current: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(current);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry === "node_modules" || entry === "dist" || entry === ".git") continue;
      const path = join(current, entry);
      let isDir = false;
      try {
        isDir = readdirSync(path).length >= 0;
      } catch {
        isDir = false;
      }
      if (isDir) {
        walk(path);
        continue;
      }
      if (entry === "package.json" && path !== out[0]) out.push(path);
    }
  };
  for (const sub of ["packages", "apps"]) walk(join(dir, sub));
  return out;
}

/** Repo-relative, forward slashes, no leading `./`. */
function rel(dir: string, path: string): string {
  return relative(dir, path).split(sep).join("/");
}

export type Finding = { kind: string; detail: string };

/** Package name from a lockfile `node_modules/...` key. */
export function packageNameFromKey(key: string): string {
  const idx = key.lastIndexOf("node_modules/");
  return idx < 0 ? key : key.slice(idx + "node_modules/".length);
}

export function checkDependencies(
  dir: string,
  lock: Lockfile,
  manifests: readonly string[],
  overrides: Record<string, string>,
  knownDeprecated: ReadonlyArray<{ name: string; reason: string }> = KNOWN_DEPRECATED,
): { findings: Finding[]; scanned: number; notes: string[] } {
  const findings: Finding[] = [];
  const notes: string[] = [];
  const packages = lock.packages ?? {};

  if (manifests.length === 0) {
    findings.push({ kind: "no-manifests", detail: "no package.json files discovered" });
  }

  // 1. Every workspace manifest must be represented in the lockfile.
  for (const manifest of manifests) {
    const key = rel(dir, manifest).replace(/\/package\.json$/, "");
    const lockKey = key === "package.json" ? "" : key;
    if (lockKey !== "" && packages[lockKey] === undefined) {
      findings.push({
        kind: "unresolved-workspace",
        detail: `${rel(dir, manifest)} has no lockfile entry (${lockKey || "."})`,
      });
    }
  }

  // 2. Deprecations, minus the documented upstream blocks.
  const known = new Set(knownDeprecated.map((k) => k.name));
  const seenKnown = new Set<string>();

  for (const [key, entry] of Object.entries(packages)) {
    if (key === "") continue;
    if (entry.deprecated === undefined || entry.deprecated === false) continue;
    const name = packageNameFromKey(key);
    const where = `${name}@${entry.version ?? "?"}`;
    if (known.has(name)) {
      seenKnown.add(name);
      continue;
    }
    const text = typeof entry.deprecated === "string" ? `: ${entry.deprecated}` : "";
    findings.push({ kind: "deprecated", detail: `${where}${text}` });
  }

  // A documented block that is no longer present means the note is stale.
  for (const { name } of knownDeprecated) {
    if (seenKnown.has(name)) continue;
    const stillThere = Object.keys(packages).some(
      (key) => key !== "" && packageNameFromKey(key) === name,
    );
    if (!stillThere) {
      findings.push({
        kind: "stale-known-deprecated",
        detail: `${name} is gone from the lockfile; drop its KNOWN_DEPRECATED entry`,
      });
    }
  }

  // 3. Each override must still match exactly one resolved version.
  for (const [name, spec] of Object.entries(overrides)) {
    const resolved = Object.entries(packages)
      .filter(([key]) => key !== "" && packageNameFromKey(key) === name)
      .map(([, entry]) => entry.version)
      .filter((v): v is string => typeof v === "string");
    if (resolved.length === 0) {
      findings.push({
        kind: "inert-override",
        detail: `overrides["${name}"] (${spec}) matches no resolved package; remove it`,
      });
      continue;
    }
    const unique = new Set(resolved);
    if (unique.size > 1) {
      findings.push({
        kind: "overridden-multiple",
        detail: `overrides["${name}"] (${spec}) but ${unique.size} versions resolve: ${[...unique].join(", ")}`,
      });
      continue;
    }
    // Satisfying the declared range is npm's job; the sensor only proves the
    // override still bites something, so a stale entry cannot linger.
    notes.push(`overrides["${name}"] ${spec} → ${[...unique][0] ?? "?"}`);
  }

  const scanned = Object.keys(packages).filter((k) => k !== "").length;
  if (scanned === 0) {
    findings.push({
      kind: "no-resolved-packages",
      detail: "lockfile resolved zero packages (INV-006: empty set is a failure)",
    });
  }

  return { findings, scanned, notes };
}

/**
 * One npm install executed in a Dockerfile stage that never received the
 * canonical `.npmrc` (issue #181, regression guard for PR #179's native
 * install failure class).
 */
export type NpmStageViolation = { stage: string; line: number; command: string };

const NPM_INSTALL = /\bnpm (?:ci|install)\b/;
const COPY = /^(COPY|ADD)\b/;
const FROM = /^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/i;

/**
 * Parse a Dockerfile and flag every stage whose `npm ci`/`npm install` runs
 * without `.npmrc` copied into that stage (directly or inherited from a base
 * stage via `FROM <stage>`). Line-based on purpose: it has no Docker build
 * semantics, only the file/layout contract this repo relies on. Multi-line
 * `RUN`/`COPY` continuations are joined; heredocs and `--from=` re-exports of
 * `.npmrc` count as present because a build would fail without the source.
 */
export function findUnconfiguredNpmStages(dockerfile: string): NpmStageViolation[] {
  const violations: NpmStageViolation[] = [];
  type Stage = { name: string; hasNpmrc: boolean };
  const stages = new Map<string, Stage>();
  let current: Stage | undefined;

  const rawLines = dockerfile.split(/\r?\n/);
  const statements: Array<{ text: string; line: number }> = [];
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i] ?? "";
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    let text = line;
    const lineNo = i + 1;
    while (text.trimEnd().endsWith("\\") && i + 1 < rawLines.length) {
      text = `${text.trimEnd().slice(0, -1)} ${rawLines[++i] ?? ""}`;
    }
    statements.push({ text, line: lineNo });
  }

  for (const { text, line } of statements) {
    const from = text.match(FROM);
    if (from !== null) {
      const name = (from[2] ?? from[1] ?? "").trim();
      const base = stages.get((from[1] ?? "").trim());
      current = { name, hasNpmrc: base?.hasNpmrc ?? false };
      stages.set(name, current);
      continue;
    }
    if (current === undefined) continue;
    if (COPY.test(text) && text.split(/\s+/).includes(".npmrc")) {
      current.hasNpmrc = true;
      continue;
    }
    if (/^RUN\b/i.test(text) && NPM_INSTALL.test(text) && !current.hasNpmrc) {
      violations.push({ stage: current.name, line, command: text.trim() });
    }
  }
  return violations;
}

/**
 * True for top-level package entries only: `node_modules/name` or
 * `node_modules/@scope/name`. Nested copies (`node_modules/a/node_modules/b`)
 * are resolved by their parent, so comparing them here would double-count.
 * Plain string checks rather than a regex: the shape is fixed, and Codacy's
 * `detect-unsafe-regex` heuristic flags the equal regex as risky.
 */
export function isTopLevelPackageKey(key: string): boolean {
  const prefix = "node_modules/";
  if (!key.startsWith(prefix)) return false;
  const rest = key.slice(prefix.length);
  const firstSlash = rest.indexOf("/");
  // An unscoped name never starts with "@"; a scoped entry always has a slash.
  if (firstSlash === -1) return rest.length > 0 && !rest.startsWith("@");
  if (!rest.startsWith("@")) return false;
  const scopeLength = firstSlash - 1; // characters between "@" and "/"
  const nameLength = rest.length - firstSlash - 1;
  return scopeLength > 0 && nameLength > 0 && rest.indexOf("/", firstSlash + 1) === -1;
}

/**
 * Compare the committed lockfile against npm's hidden lockfile
 * (`node_modules/.package-lock.json`), which records the tree that is
 * actually installed. A version mismatch means the tree drifted from the
 * lockfile — the fix is `npm ci`, never a manual pin.
 *
 * Deliberately pure over the two lock objects: the caller reads the hidden
 * lockfile (the CLI uses its fixed repo-relative path), so this module adds
 * no dynamic-path filesystem access.
 */
export function checkInstalledVersions(
  lock: Lockfile,
  installed: Lockfile,
): { warnings: string[]; checked: number } {
  const warnings: string[] = [];
  const expected = lock.packages ?? {};
  const actual = installed.packages ?? {};
  const installedVersions = new Map(
    Object.entries(actual).map(([key, entry]) => [key, entry.version] as const),
  );

  let checked = 0;
  for (const [key, entry] of Object.entries(expected)) {
    if (!isTopLevelPackageKey(key)) continue;
    const installedVersion = installedVersions.get(key);
    if (installedVersion === undefined || entry.version === undefined) continue;
    checked += 1;
    if (installedVersion !== entry.version) {
      warnings.push(
        `${key.slice("node_modules/".length)}: installed ${installedVersion} but lockfile has ${entry.version}`,
      );
    }
  }

  return { warnings, checked };
}

/** CLI entrypoint: only when this file is run directly, so the module stays
 * importable by tests without executing checks or writing to stdout. */
const isEntrypoint =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("deps-check.ts") || process.argv[1].endsWith("deps-check.js"));

function main(): void {
  const lockPath = join(ROOT, "package-lock.json");
  if (!existsSync(lockPath)) {
    console.error("deps: FAIL — package-lock.json not found (run npm install)");
    process.exit(1);
  }

  const lock = JSON.parse(readFileSync(lockPath, "utf8")) as Lockfile;
  const manifests = workspaceManifests(ROOT);

  let overrides: Record<string, string> = {};
  try {
    const rootPkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      overrides?: Record<string, string>;
    };
    overrides = rootPkg.overrides ?? {};
  } catch {
    console.error("deps: FAIL — cannot read the root package.json");
    process.exit(1);
  }

  const { findings, scanned } = checkDependencies(ROOT, lock, manifests, overrides);

  // Advisory: warn about CUDA skip configuration
  const cudaSkipEnv = process.env.ONNXRUNTIME_NODE_INSTALL_CUDA;
  const npmrcPath = join(ROOT, ".npmrc");
  const npmrcExists = existsSync(npmrcPath);
  let hasNpmrcSkip = false;
  if (npmrcExists) {
    const npmrc = readFileSync(npmrcPath, "utf8");
    hasNpmrcSkip = npmrc.includes("onnxruntime-node-install-cuda=skip");
    if (hasNpmrcSkip) {
      console.warn(
        "deps: NOTE — .npmrc contains deprecated onnxruntime-node-install-cuda=skip config",
      );
    }
  }
  if (cudaSkipEnv === "skip") {
    console.warn("deps: NOTE — ONNXRUNTIME_NODE_INSTALL_CUDA=skip is set (good)");
  } else if (!hasNpmrcSkip) {
    console.warn(
      "deps: WARN — Neither ONNXRUNTIME_NODE_INSTALL_CUDA=skip nor .npmrc skip config found; tar vulnerability path may be active on Linux",
    );
  }

  // Advisory: warn about lockfile-installed mismatches (does not fail the gate).
  // npm's hidden lockfile records the tree that is actually installed. The
  // fixed repo-relative literal path keeps this sensor free of dynamic-path
  // filesystem lookups (Codacy security/detect-non-literal-fs-filename).
  if (existsSync("node_modules/.package-lock.json")) {
    try {
      const installed = JSON.parse(
        readFileSync("node_modules/.package-lock.json", "utf8"),
      ) as Lockfile;
      const installedCheck = checkInstalledVersions(lock, installed);
      if (installedCheck.warnings.length > 0) {
        console.warn(
          `deps: WARN — ${installedCheck.warnings.length} package(s) differ from lockfile (run npm ci):`,
        );
        for (const w of installedCheck.warnings) console.warn(`  ${w}`);
      }
    } catch {
      console.warn(
        "deps: NOTE — node_modules/.package-lock.json is unreadable; drift check skipped",
      );
    }
  } else {
    console.warn(
      "deps: NOTE — node_modules/.package-lock.json missing; run npm ci to enable the drift check",
    );
  }

  const dockerfilePath = join(ROOT, "Dockerfile");
  if (existsSync(dockerfilePath)) {
    for (const violation of findUnconfiguredNpmStages(readFileSync(dockerfilePath, "utf8"))) {
      findings.push({
        kind: "npm-stage-missing-npmrc",
        detail: `Dockerfile stage "${violation.stage}" (line ${violation.line}) runs an npm install without .npmrc: ${violation.command}`,
      });
    }
  }

  if (findings.length > 0) {
    console.error(`deps: FAIL (${findings.length} finding(s) across ${scanned} resolved packages)`);
    for (const finding of findings) console.error(`  [${finding.kind}] ${finding.detail}`);
    process.exit(1);
  }

  const workspaces = manifests.filter((p) => p !== join(ROOT, "package.json")).length;
  console.log(
    `deps: PASS (${scanned} resolved packages, ${workspaces} workspace manifests, ` +
      `${KNOWN_DEPRECATED.length} documented upstream blocks, ${Object.keys(overrides).length} override(s))`,
  );
}

if (isEntrypoint) main();
