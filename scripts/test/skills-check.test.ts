import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const SKILLS_SCRIPT = join(ROOT, "scripts", "skills-check.ts");
const TSX_CLI = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const BODY = "A fixture procedure describes a bounded local validation step. ".repeat(5);
const roots: string[] = [];

type LineEnding = "\n" | "\r\n";

function createRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "do-sift-skills-check-"));
  roots.push(root);
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ scripts: { "skills:check": "tsx scripts/skills-check.ts" } }),
  );
  return root;
}

function writeSkill(
  root: string,
  frontmatter: string[],
  eol: LineEnding = "\n",
  body: string = BODY,
): void {
  const path = join(root, ".agents", "skills", "probe", "SKILL.md");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, ["---", ...frontmatter, "---", "", body].join(eol));
}

function runCheck(root: string): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [TSX_CLI, SKILLS_SCRIPT], {
    cwd: root,
    encoding: "utf8",
    timeout: 30_000,
  });
  return {
    status: result.status,
    output: [result.stdout, result.stderr, result.error?.message].filter(Boolean).join(""),
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const EOLS: Array<[string, LineEnding]> = [
  ["LF", "\n"],
  ["CRLF", "\r\n"],
];

describe.each(EOLS)("skills-check frontmatter with %s line endings", (_label, eol) => {
  it("rejects an empty description followed by a long sibling field", () => {
    const root = createRoot();
    writeSkill(
      root,
      [
        "name: probe",
        "description:",
        "compatibility: a deliberately long compatibility string that must not count as the description",
      ],
      eol,
    );

    const result = runCheck(root);

    expect(result.status, result.output).not.toBe(0);
    expect(result.output).toContain("description missing or too short");
  });

  it("rejects whitespace-only descriptions", () => {
    const root = createRoot();
    writeSkill(root, ["name: probe", "description: \t   "], eol);

    const result = runCheck(root);

    expect(result.status, result.output).not.toBe(0);
    expect(result.output).toContain("description missing or too short");
  });

  it("rejects null and nested-only descriptions", () => {
    for (const descriptionLines of [
      ["description: null"],
      ["description: ~"],
      ["description:", "  summary: a nested value long enough to look like a description"],
      ['description: "   "'],
    ]) {
      const root = createRoot();
      writeSkill(root, ["name: probe", ...descriptionLines], eol);

      const result = runCheck(root);

      expect(result.status, result.output).not.toBe(0);
      expect(result.output).toContain("description missing or too short");
    }
  });

  it("accepts a quoted description at the trimmed 20-character boundary", () => {
    const root = createRoot();
    writeSkill(root, ["name: probe", 'description: "   12345678901234567890   "'], eol);

    const result = runCheck(root);

    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("skills: PASS");
  });
});

describe("skills-check existing validation", () => {
  it("accepts a valid fixture and measures the trimmed description", () => {
    const root = createRoot();
    writeSkill(root, ["name: probe", "description: 12345678901234567890"]);

    const result = runCheck(root);

    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("skills: PASS");
  });

  it("rejects a description one character below the boundary", () => {
    const root = createRoot();
    writeSkill(root, ["name: probe", "description: 1234567890123456789"]);

    const result = runCheck(root);

    expect(result.status, result.output).not.toBe(0);
    expect(result.output).toContain("description missing or too short");
  });

  it("keeps directory name, referenced script, and body checks", () => {
    const root = createRoot();
    writeSkill(root, ["name: other", "description: 12345678901234567890"]);
    expect(runCheck(root).output).toContain("frontmatter.name");

    writeSkill(root, ["name: probe", "description: 12345678901234567890"], "\n", "npm run missing");
    expect(runCheck(root).output).toContain("references unknown npm run");

    writeSkill(root, ["name: probe", "description: 12345678901234567890"], "\n", "short body");
    expect(runCheck(root).output).toContain("body too short");
  });
});
