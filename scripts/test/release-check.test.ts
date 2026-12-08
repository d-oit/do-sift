import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const CHECK_SCRIPT = join(ROOT, "scripts/release-check.ts");
const PREFLIGHT_SCRIPT = join(ROOT, "scripts/check-release-preflight.sh");
const TSX_CLI = join(ROOT, "node_modules/tsx/dist/cli.mjs");
const repos: string[] = [];

type TagState = "absent" | "head" | "stale";

function releaseRepo(tagState: TagState = "absent"): string {
  const root = mkdtempSync(join(tmpdir(), "do-sift-release-check-"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(PREFLIGHT_SCRIPT, join(root, "scripts/check-release-preflight.sh"));
  repos.push(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["config", "user.email", "release-test@example.invalid"], { cwd: root });
  execFileSync("git", ["config", "user.name", "release test"], { cwd: root });
  writeFileSync(join(root, "VERSION"), "1.2.3\n");
  writeFileSync(join(root, "package.json"), '{"name":"fixture","version":"1.2.3"}\n');
  writeFileSync(join(root, "CHANGELOG.md"), "# Changelog\n\n## [1.2.3] — UNRELEASED\n");
  execFileSync("git", ["add", "VERSION", "package.json", "CHANGELOG.md"], { cwd: root });
  execFileSync("git", ["commit", "-qm", "chore: fixture"], { cwd: root });
  if (tagState !== "absent") {
    execFileSync("git", ["tag", "v1.2.3"], { cwd: root });
    if (tagState === "stale") {
      writeFileSync(join(root, "README.md"), "new commit\n");
      execFileSync("git", ["add", "README.md"], { cwd: root });
      execFileSync("git", ["commit", "-qm", "docs: advance head"], { cwd: root });
    }
  }
  return root;
}

function runCheck(root: string, mode?: string) {
  const env = { ...process.env };
  delete env.DO_SIFT_RELEASE_MODE;
  if (mode !== undefined) env.DO_SIFT_RELEASE_MODE = mode;
  return spawnSync(process.execPath, [TSX_CLI, CHECK_SCRIPT], { cwd: root, encoding: "utf8", env });
}

function runPreflight(root: string, mode?: string) {
  const env = { ...process.env };
  delete env.DO_SIFT_RELEASE_MODE;
  if (mode !== undefined) env.DO_SIFT_RELEASE_MODE = mode;
  return spawnSync("bash", [join(root, "scripts/check-release-preflight.sh")], {
    cwd: root,
    encoding: "utf8",
    env,
  });
}

afterEach(() => {
  for (const root of repos.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("release check modes", () => {
  it("rejects an existing tag for candidates but accepts exact-tag recovery", () => {
    const root = releaseRepo("head");
    expect(runCheck(root).status).toBe(1);
    expect(runCheck(root).stderr).toContain("tag v1.2.3 already exists");
    expect(runCheck(root, "recovery").status).toBe(0);
    expect(runPreflight(root).status).toBe(1);
    expect(runPreflight(root, "recovery").status).toBe(0);
  });

  it("requires a recovery tag and rejects a tag that points away from HEAD", () => {
    const untagged = releaseRepo("absent");
    expect(runCheck(untagged).status).toBe(0);
    expect(runPreflight(untagged).status).toBe(0);
    expect(runCheck(untagged, "recovery").stderr).toContain("recovery requires existing tag");
    expect(runPreflight(untagged, "recovery").stderr).toContain("recovery requires existing tag");

    const stale = releaseRepo("stale");
    expect(runCheck(stale, "recovery").stderr).toContain(
      "does not point to the checked-out commit",
    );
    expect(runPreflight(stale, "recovery").stderr).toContain(
      "does not point to the checked-out commit",
    );
  });

  it("allows dry runs with no tag or an exact tag and rejects unknown modes", () => {
    const untagged = releaseRepo("absent");
    expect(runCheck(untagged, "dry-run").status).toBe(0);
    expect(runPreflight(untagged, "dry-run").status).toBe(0);

    const tagged = releaseRepo("head");
    expect(runCheck(tagged, "dry-run").status).toBe(0);
    expect(runPreflight(tagged, "dry-run").status).toBe(0);
    expect(runCheck(untagged, "unknown").stderr).toContain("invalid DO_SIFT_RELEASE_MODE");
    expect(runPreflight(untagged, "unknown").status).toBe(2);
  });
});
