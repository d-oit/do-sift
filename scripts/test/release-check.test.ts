import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createLiveRunIdBase } from "../live-run-artifacts.js";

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

  describe("candidate pin agreement", () => {
    function runTsPreflight(root: string) {
      const env = { ...process.env };
      delete env.DO_SIFT_RELEASE_MODE;
      return spawnSync(process.execPath, [TSX_CLI, join(ROOT, "scripts/release-preflight.ts")], {
        cwd: root,
        encoding: "utf8",
        env,
      });
    }

    const both = (root: string) => [runPreflight(root), runTsPreflight(root)] as const;

    it.each([
      ["LF", "1.2.3\n"],
      ["CRLF", "1.2.3\r\n"],
      ["outer whitespace", "  1.2.3 \n"],
    ])("accepts a valid pin with %s", (_label, version) => {
      const root = releaseRepo("absent");
      writeFileSync(join(root, "VERSION"), version);
      for (const result of both(root)) expect(result.status, result.stderr).toBe(0);
    });

    it("rejects a four-part version even when package and changelog match it", () => {
      const root = releaseRepo("absent");
      for (const file of ["VERSION", "package.json", "CHANGELOG.md"]) {
        const path = join(root, file);
        const content = readFileSync(path, "utf8").replaceAll("1.2.3", "1.2.3.4");
        writeFileSync(path, content);
      }
      for (const result of both(root)) {
        expect(result.status, result.stderr).toBe(1);
        expect(result.stderr).toContain("not plain MAJOR.MINOR.PATCH");
      }
    });

    it("rejects interior whitespace in the pin", () => {
      const root = releaseRepo("absent");
      writeFileSync(join(root, "VERSION"), "1. 2.3\n");
      for (const result of both(root)) {
        expect(result.status, result.stderr).toBe(1);
        expect(result.stderr).toContain("not plain MAJOR.MINOR.PATCH");
      }
    });

    it("rejects a missing or empty package version", () => {
      for (const manifest of ['{"name":"fixture"}\n', '{"name":"fixture","version":""}\n']) {
        const root = releaseRepo("absent");
        writeFileSync(join(root, "package.json"), manifest);
        for (const result of both(root)) {
          expect(result.status, result.stderr).toBe(1);
          expect(result.stderr).toContain("package.json version unreadable");
        }
      }
    });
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

describe("release check live-run artifacts", () => {
  it("fails on a recorded failure even when a later run passed", () => {
    const root = releaseRepo("absent");
    const qualityDir = join(root, "evals", "quality");
    mkdirSync(qualityDir, { recursive: true });
    const runIdBase = createLiveRunIdBase({
      provider: "openai-compat",
      modelId: "vendor/model",
      executedAtUtc: "2026-12-16T10:15:30.123Z",
    });
    const failed = `${runIdBase}-aaaaaaaa.json`;
    const passed = `${runIdBase}-bbbbbbbb.json`;
    writeFileSync(join(qualityDir, failed), '{"runId":"x","passed":false}\n');
    writeFileSync(join(qualityDir, passed), '{"runId":"y","passed":true}\n');

    const result = runCheck(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `live evaluation artifact ${failed} indicates a failed gate run`,
    );
    expect(result.stderr).not.toContain(passed);
  });

  it("ignores an archived superseded failure but keeps it on disk", () => {
    const root = releaseRepo("absent");
    const qualityDir = join(root, "evals", "quality");
    mkdirSync(join(qualityDir, "archive"), { recursive: true });
    const archived = "live-run-openai-compat-vendor-model-20261216T101530123Z-aaaaaaaa.json";
    writeFileSync(join(qualityDir, "archive", archived), '{"passed":false}\n');

    expect(runCheck(root).status).toBe(0);
    expect(existsSync(join(qualityDir, "archive", archived))).toBe(true);

    renameSync(join(qualityDir, "archive", archived), join(qualityDir, archived));
    const restored = runCheck(root);
    expect(restored.status).toBe(1);
    expect(restored.stderr).toContain(`live evaluation artifact ${archived}`);
  });
});
