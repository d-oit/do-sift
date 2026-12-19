/**
 * do-sift deterministic policy checks (plans/invariants.json).
 * A deliberate violation must fail this script (FND-09); a silently green
 * check is treated as a failure (INV-006).
 */
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import * as ast from "typescript7/ast";
import { API } from "typescript7/sync";

const ROOT = process.cwd();
const findings: string[] = [];

function addFinding(check: string, message: string): void {
  findings.push(`[${check}] ${message}`);
}

/** Collect maintained source files (code only — prose may discuss anything). */
function collectFiles(dir: string, out: string[] = []): string[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- dir is a repo root or a non-symlink directory entry
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) return out;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- dir is verified as a non-symlink directory under the repository root
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
      collectFiles(p, out);
    } else if (entry.isFile()) {
      out.push(p);
    }
  }
  return out;
}

const CODE_EXT = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".yml", ".yaml"]);
const EXECUTABLE_EXT = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);
const SCAN_DIRS = ["packages", "apps", "scripts", ".github"].map((d) => join(ROOT, d));
const codeFiles = SCAN_DIRS.flatMap((d) => collectFiles(d)).filter(
  (f) => CODE_EXT.has(extname(f)) && !f.endsWith("package-lock.json"),
);

const PYTHON_INVOCATION_WORDS = [["py", "thon"].join(""), ["p", "ip"].join("")];

/**
 * True if `line` contains an interpreter or package-manager invocation token at a
 * token boundary, optionally suffixed with "3". Mirrors the prior deterministic
 * pattern without constructing a RegExp; the literal form would match this
 * scanner's own source.
 */
function containsPythonInvocation(line: string): boolean {
  const before = /[\s"'\x60(=:,{]/u;
  const wordChar = /\w/u;
  for (let i = 0; i < line.length; i++) {
    const word = PYTHON_INVOCATION_WORDS.find((w) => line.startsWith(w, i));
    if (word === undefined) continue;
    const afterWord = i + word.length;
    const end = line.charAt(afterWord) === "3" ? afterWord + 1 : afterWord;
    if (i > 0 && !before.test(line.charAt(i - 1))) continue;
    const following = line.charAt(end);
    if (following !== "" && wordChar.test(following)) continue;
    return true;
  }
  return false;
}

// ---- check: noPython (INV-001) -------------------------------------------
function checkNoPython(): void {
  const pythonFileNames = new Set([
    "pyproject.toml",
    "requirements.txt",
    "setup.py",
    "setup.cfg",
    "pipfile",
    "poetry.lock",
  ]);
  const allMaintained = [...SCAN_DIRS, join(ROOT, ".agents"), ROOT].flatMap((d) => collectFiles(d));
  for (const f of allMaintained) {
    const base = f.slice(f.lastIndexOf(sep) + 1).toLowerCase();
    if (base.endsWith(".py")) addFinding("noPython", `authored Python file: ${rel(f)}`);
    if (pythonFileNames.has(base)) addFinding("noPython", `Python manifest: ${rel(f)}`);
  }
  for (const f of codeFiles) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the walker emits only non-symlink files beneath repository roots
    const lines = readFileSync(f, "utf8").split(/\r?\n/);
    lines.forEach((line, i) => {
      if (
        containsPythonInvocation(line) &&
        !line.trimStart().startsWith("//") &&
        !line.includes(["py", "thon", "-free"].join("")) &&
        !line.includes("no Python")
      ) {
        addFinding(
          "noPython",
          `${rel(f)}:${i + 1} possible Python invocation: ${line.trim().slice(0, 120)}`,
        );
      }
    });
  }
}

/**
 * TS 7.1 API host (plan 119). The API talks to the compiler process; every
 * source file, symbol and node it hands out is owned by a snapshot, so
 * `withCompiler` creates one per call and always disposes it.
 */
function withCompiler<T>(use: (api: API) => T): T {
  const api = new API();
  try {
    return use(api);
  } finally {
    api.close();
  }
}

function collectComments(node: ast.Node, source: string, comments: Map<number, number>): void {
  for (const range of ast.getLeadingCommentRanges(source, node.pos) ?? []) {
    comments.set(range.pos, range.end);
  }
  for (const range of ast.getTrailingCommentRanges(source, node.end) ?? []) {
    comments.set(range.pos, range.end);
  }
  node.forEachChild((child) => {
    collectComments(child, source, comments);
  });
}

function stripComments(api: API, fileName: string, source: string): string {
  const lease = api.createSourceFile(fileName, source);
  try {
    const comments = new Map<number, number>();
    collectComments(lease.sourceFile, source, comments);

    const orderedComments = [...comments].sort(([startA], [startB]) => startA - startB);
    let stripped = "";
    let cursor = 0;
    for (const [start, end] of orderedComments) {
      stripped += source.slice(cursor, start);
      stripped += source.slice(start, end).replace(/[^\r\n]/gu, " ");
      cursor = end;
    }
    return stripped + source.slice(cursor);
  } finally {
    lease.dispose();
  }
}

// ---- check: noStealthPatterns (INV-004) -----------------------------------
function checkNoStealthPatterns(): void {
  const patterns: Array<[RegExp, string]> = [
    [/stealth/iu, "stealth plugin/reference"],
    [/webdriver[._-]?(spoof|patch|hide)/iu, "webdriver spoofing"],
    [/fingerprint[._-]?(spoof|inject|patch)/iu, "fingerprint tampering"],
    [/captcha/iu, "captcha handling (solving/bypass is out of scope)"],
    [/capsolver|2captcha|anticaptcha/iu, "captcha solver service"],
    [/navigator\.webdriver\s*=/u, "navigator.webdriver override"],
  ];
  const harnessFiles = codeFiles.filter(
    (f) =>
      EXECUTABLE_EXT.has(extname(f)) &&
      (f.includes(`${sep}packages${sep}`) || f.includes(`${sep}apps${sep}`)) &&
      !f.includes(`${sep}packages${sep}contracts${sep}`) &&
      !f.includes(`${sep}test${sep}`) &&
      !f.includes(`${sep}tests${sep}`),
  );
  withCompiler((api) => {
    for (const f of harnessFiles) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the walker emits only non-symlink files beneath repository roots
      const lines = stripComments(api, f, readFileSync(f, "utf8")).split(/\r?\n/u);
      lines.forEach((line, i) => {
        for (const [re, label] of patterns) {
          if (re.test(line)) addFinding("noStealthPatterns", `${rel(f)}:${i + 1} ${label}`);
        }
      });
    }
  });
}

// ---- check: noSecretLikeFiles (INV-005) ------------------------------------
function checkNoSecrets(): void {
  const forbiddenNames = [".env", ".pem", ".pfx", ".p12", "id_rsa", "id_ed25519"];
  const allMaintained = [...SCAN_DIRS, join(ROOT, ".agents"), ROOT].flatMap((d) => collectFiles(d));
  for (const f of allMaintained) {
    const base = f.slice(f.lastIndexOf(sep) + 1).toLowerCase();
    if (base === ".env.example") continue;
    if (forbiddenNames.some((n) => base === n || base.endsWith(n))) {
      addFinding("noSecretLikeFiles", `secret-like file present: ${rel(f)}`);
    }
  }
  const keyPattern = /-----BEGIN (?:RSA |OPENSSH |EC |DSA |PGP )?PRIVATE KEY-----/u;
  const tokenPattern =
    /\b(?:ghp_[A-Za-z0-9]{30,}|gho_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{40,})\b/u;
  for (const f of codeFiles) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the walker emits only non-symlink files beneath repository roots
    const text = readFileSync(f, "utf8");
    if (keyPattern.test(text)) addFinding("noSecretLikeFiles", `private key material in ${rel(f)}`);
    if (tokenPattern.test(text)) addFinding("noSecretLikeFiles", `token-like string in ${rel(f)}`);
  }
}

// ---- check: defaultDenyList (INV-007) --------------------------------------
function checkDefaultDenyList(): void {
  const p = join(ROOT, "packages", "contracts", "src", "sitepolicy.ts");
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repo-relative path built from trusted constants
  if (!existsSync(p)) {
    addFinding("defaultDenyList", "packages/contracts/src/sitepolicy.ts is missing");
    return;
  }
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repo-relative path built from trusted constants
  const text = readFileSync(p, "utf8");
  if (!text.includes("linkedin.com")) {
    addFinding("defaultDenyList", "default deny list no longer includes linkedin.com (ADR 0005)");
  }
}

// ---- check: pluginImports ---------------------------------------------------
function checkPluginImports(): void {
  const banned = [
    /from\s+["']node:(fs|net|child_process|http|https)["']/u,
    /require\(["']node:(fs|net|child_process|http|https)["']\)/u,
  ];
  const pluginDirs = [join(ROOT, "packages", "plugins")];
  const files = pluginDirs.flatMap((d) => collectFiles(d)).filter((f) => f.endsWith(".ts"));
  for (const f of files) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the walker emits only non-symlink files beneath repository roots
    const lines = readFileSync(f, "utf8").split(/\r?\n/);
    lines.forEach((line, i) => {
      for (const re of banned) {
        if (re.test(line))
          addFinding(
            "pluginImports",
            `${rel(f)}:${i + 1} plugin must use kernel services, not raw node modules`,
          );
      }
    });
  }
}

// ---- check: invariants have enforcing checks --------------------------------
interface Invariant {
  id: string;
  enforcedBy: string;
}
function checkInvariants(): void {
  const invPath = join(ROOT, "plans", "invariants.json");
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repo-relative path built from trusted constants
  if (!existsSync(invPath)) {
    addFinding("invariants", "plans/invariants.json missing");
    return;
  }
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repo-relative path built from trusted constants
  const parsed = JSON.parse(readFileSync(invPath, "utf8")) as { invariants?: Invariant[] };
  const list = parsed.invariants ?? [];
  if (list.length === 0) addFinding("invariants", "no invariants registered");
  const implementedChecks = new Set([
    "noPython",
    "noStealthPatterns",
    "noSecretLikeFiles",
    "defaultDenyList",
    "pluginImports",
    "invariants",
    "scripts/skills-check.ts",
    "scripts/eval.ts",
    "scripts/check.ts",
    "packages/kernel/test/kernel.test.ts",
  ]);
  for (const inv of list) {
    if (!inv.enforcedBy || inv.enforcedBy.trim().length === 0) {
      addFinding("invariants", `${inv.id}: empty enforcedBy`);
      continue;
    }
    const refs = inv.enforcedBy.match(/[\w./-]+\.(?:ts|json)/gu) ?? [];
    const checkNames = [...inv.enforcedBy.matchAll(/\(check \w+\)/gu)].map((match) =>
      match[0].slice("(check ".length, -1),
    );
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- invariant refs are trusted manifest literals checked against the repo root
    const okPaths = refs.every((r) => existsSync(join(ROOT, r)));
    const okChecks = checkNames.length === 0 || checkNames.every((c) => implementedChecks.has(c));
    if (!okPaths || !okChecks) {
      addFinding(
        "invariants",
        `${inv.id}: enforcedBy "${inv.enforcedBy}" references missing check(s)`,
      );
    }
  }
}

function rel(f: string): string {
  return relative(ROOT, f).split(sep).join("/");
}

function run(): number {
  checkNoPython();
  checkNoStealthPatterns();
  checkNoSecrets();
  checkDefaultDenyList();
  checkPluginImports();
  checkInvariants();

  if (findings.length === 0) {
    console.log("policy: PASS (6 checks, 0 findings)");
    return 0;
  }
  console.error(`policy: FAIL (${findings.length} finding(s))`);
  for (const f of findings) console.error(`  ${f}`);
  return 1;
}

process.exit(run());
