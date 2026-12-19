/**
 * Validates agent skills (INV-002): frontmatter, name↔directory match,
 * description presence, and that every `npm run X` command exists in the
 * root package.json. Empty skill set is a failure.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const skillsDir = join(ROOT, ".agents", "skills");
const errors: string[] = [];

if (!existsSync(skillsDir)) {
  console.error("skills: FAIL — .agents/skills/ directory missing");
  process.exit(1);
}

const entries = readdirSync(skillsDir, { withFileTypes: true }).filter((e) => e.isDirectory());
if (entries.length === 0) {
  console.error("skills: FAIL — no skills found (INV-006: empty set is a failure)");
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
  scripts?: Record<string, string>;
};
const scripts = new Set(Object.keys(pkg.scripts ?? {}));

const FRONTMATTER_KEY = /^[A-Za-z][A-Za-z0-9_-]*:/u;

/** YAML constructs the documented simple subset does not accept unquoted. */
const UNSUPPORTED_VALUE_PREFIXES = ["[", "{", "|", ">"] as const;

/**
 * Top-level `key: value` scalars from the documented simple frontmatter subset
 * (plan 114). Each line is parsed on its own so a value cannot consume a
 * sibling field. Anything outside the subset is reported, never guessed:
 * repeated keys, indented continuations, comment-only values and unquoted
 * flow/block indicators. This is not a general YAML parser.
 */
function parseFrontmatterScalars(
  fm: string,
  skill: string,
): { values: Map<string, string>; unsupported: Set<string> } {
  const values = new Map<string, string>();
  const unsupported = new Set<string>();
  for (const line of fm.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    if (!FRONTMATTER_KEY.test(line)) {
      errors.push(`${skill}: unsupported frontmatter scalar`);
      continue;
    }
    const colon = line.indexOf(":");
    const key = line.slice(0, colon);
    const raw = line.slice(colon + 1).replace(/^[ \t]+/u, "");
    if (values.has(key) || unsupported.has(key)) {
      errors.push(`${skill}: duplicate frontmatter key ${key}`);
      continue;
    }
    if (raw.startsWith("#") || UNSUPPORTED_VALUE_PREFIXES.some((p) => raw.startsWith(p))) {
      unsupported.add(key);
      errors.push(`${skill}: unsupported frontmatter scalar`);
      continue;
    }
    values.set(key, raw);
  }
  return { values, unsupported };
}

/**
 * Actual trimmed scalar text: unwraps matching quotes. Null, whitespace-only,
 * and unterminated quoted values count as empty.
 */
function scalarValue(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  if (value.length === 0 || value === "~" || value.toLowerCase() === "null") return "";
  const quote = value[0];
  if (quote === '"' || quote === "'") {
    if (value.length < 2 || value[value.length - 1] !== quote) return "";
    return value.slice(1, -1).trim();
  }
  return value;
}

for (const dir of entries) {
  const path = join(skillsDir, dir.name, "SKILL.md");
  if (!existsSync(path)) {
    errors.push(`${dir.name}: SKILL.md missing`);
    continue;
  }
  const text = readFileSync(path, "utf8");
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/u.exec(text);
  const fm = m?.[1];
  if (!m || !fm) {
    errors.push(`${dir.name}: frontmatter missing`);
    continue;
  }
  const { values: fields, unsupported } = parseFrontmatterScalars(fm, dir.name);
  const name = scalarValue(fields.get("name"));
  const description = scalarValue(fields.get("description"));
  if (!name) {
    errors.push(`${dir.name}: frontmatter.name missing`);
  } else if (name !== dir.name) {
    errors.push(`${dir.name}: frontmatter.name "${name}" ≠ directory name`);
  }
  // An unsupported description form is already reported by the parser; the
  // length floor still covers absent, empty, null and nested-only values.
  if (!unsupported.has("description") && description.length < 20) {
    errors.push(`${dir.name}: description missing or too short`);
  }
  const body = text.slice(m[0].length);
  if (body.trim().length < 200) {
    errors.push(`${dir.name}: body too short to be a usable procedure`);
  }
  for (const cmd of body.matchAll(/npm run ([a-z:0-9-]+)/gu)) {
    const script = cmd[1] ?? "";
    if (!scripts.has(script)) {
      errors.push(`${dir.name}: references unknown npm run "${script}"`);
    }
  }
}

if (errors.length > 0) {
  console.error(`skills: FAIL (${errors.length} error(s))`);
  for (const e of errors) console.error(`  ${e}`);
  process.exit(1);
}
console.log(`skills: PASS (${entries.length} skills validated)`);
