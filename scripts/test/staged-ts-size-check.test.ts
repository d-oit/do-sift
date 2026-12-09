import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const CHECK_SCRIPT = join(ROOT, "scripts/staged-ts-size-check.ts");
const TSX_CLI = join(ROOT, "node_modules/tsx/dist/cli.mjs");
const repos: string[] = [];

function createRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "do-sift-staged-ts-size-"));
  repos.push(root);
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  execFileSync("git", ["config", "user.email", "staged-ts-size@example.invalid"], { cwd: root });
  execFileSync("git", ["config", "user.name", "staged-ts-size test"], { cwd: root });
  writeFileSync(join(root, "tracked.ts"), "export const tracked = true;\n");
  execFileSync("git", ["add", "--", "tracked.ts"], { cwd: root });
  execFileSync("git", ["commit", "--quiet", "-m", "fixture"], { cwd: root });
  return root;
}

function stageFile(root: string, path: string, contents: string): void {
  const absolute = join(root, path);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, contents);
  execFileSync("git", ["add", "--", path], { cwd: root });
}

function sourceLines(count: number): string {
  return `${Array.from({ length: count }, (_, index) => `export const row${index} = ${index};`).join("\n")}\n`;
}

function runCheck(root: string, maxLines?: number) {
  const env = { ...process.env };
  delete env.DO_SIFT_MAX_NEW_TS_LINES;
  if (maxLines !== undefined) env.DO_SIFT_MAX_NEW_TS_LINES = String(maxLines);
  return spawnSync(process.execPath, [TSX_CLI, CHECK_SCRIPT], {
    cwd: root,
    encoding: "utf8",
    env,
    timeout: 30_000,
  });
}

afterEach(() => {
  for (const root of repos.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("staged TypeScript file-size advisory", () => {
  it("warns successfully above the default limit and handles paths with spaces", () => {
    const root = createRepo();
    stageFile(root, "new files/exact-limit.ts", sourceLines(300));
    stageFile(root, "new files/oversized file.ts", sourceLines(301));

    const result = runCheck(root);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("new files/oversized file.ts");
    expect(result.stderr).toContain("301 lines (limit 300)");
    expect(result.stderr).not.toContain("exact-limit.ts");
  });

  it("uses the configured limit and ignores non-additions and non-.ts files", () => {
    const root = createRepo();
    writeFileSync(join(root, "tracked.ts"), sourceLines(301));
    execFileSync("git", ["add", "--", "tracked.ts"], { cwd: root });
    stageFile(root, "new.tsx", sourceLines(4));
    stageFile(root, "notes.md", sourceLines(4));
    stageFile(root, "configured.ts", sourceLines(3));

    const result = runCheck(root, 2);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("configured.ts");
    expect(result.stderr).toContain("3 lines (limit 2)");
    expect(result.stderr).not.toContain("tracked.ts");
    expect(result.stderr).not.toContain("new.tsx");
    expect(result.stderr).not.toContain("notes.md");
  });

  it("is silent when no staged addition qualifies", () => {
    const root = createRepo();

    const result = runCheck(root);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
  });
});
