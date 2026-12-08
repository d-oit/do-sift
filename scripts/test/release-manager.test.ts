import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const MANAGER = join(ROOT, "scripts/release-manager.sh");
const repos: string[] = [];

function releaseRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "do-sift-release-manager-"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(MANAGER, join(root, "scripts/release-manager.sh"));
  repos.push(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["config", "user.email", "release-test@example.invalid"], { cwd: root });
  execFileSync("git", ["config", "user.name", "release test"], { cwd: root });
  writeFileSync(join(root, "VERSION"), "0.2.3\n");
  execFileSync("git", ["add", "VERSION"], { cwd: root });
  execFileSync("git", ["commit", "-qm", "chore: initialize"], { cwd: root });
  execFileSync("git", ["tag", "v0.2.3"], { cwd: root });
  execFileSync("git", ["commit", "--allow-empty", "-qm", "fix: repair"], { cwd: root });
  return root;
}

function next(root: string, ...args: string[]) {
  return spawnSync("bash", [join(root, "scripts/release-manager.sh"), "next", ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

afterEach(() => {
  for (const root of repos.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("release manager completion gate", () => {
  it("holds at the tagged basis until its completion receipt is supplied", () => {
    const root = releaseRepo();
    const held = next(root, "--format", "json");
    expect(held.status).toBe(0);
    expect(JSON.parse(held.stdout).bump).toBe("pending-release");
    expect(JSON.parse(held.stdout).next).toBe("");

    const verified = next(root, "--format", "json", "--published", "v0.2.3");
    expect(verified.status).toBe(0);
    expect(JSON.parse(verified.stdout)).toMatchObject({
      bump: "patch",
      next: "0.2.4",
      basis: "v0.2.3",
      worthy: 1,
    });
  });

  it("keeps an untagged workspace version pending and rejects malformed receipt lists", () => {
    const root = releaseRepo();
    execFileSync("git", ["tag", "-d", "v0.2.3"], { cwd: root, stdio: "ignore" });
    const pending = next(root, "--format", "json");
    expect(pending.status).toBe(0);
    expect(JSON.parse(pending.stdout).bump).toBe("pending");

    const malformed = next(root, "--published", "v0.2.3,not-a-tag");
    expect(malformed.status).toBe(2);
    expect(malformed.stderr).toContain("invalid --published tag list");
  });

  it("runs real self-test assertions and rejects unknown options", () => {
    const selfTest = spawnSync("bash", [MANAGER, "--self-test"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(selfTest.status).toBe(0);
    expect(selfTest.stdout).toContain("release-manager self-test: PASS");

    const root = releaseRepo();
    const unknown = next(root, "--mystery", "value");
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain("unknown next option");
  });
});
