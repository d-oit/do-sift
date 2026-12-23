/**
 * Live-run artifact identity (plan 124, issue #317): every invocation gets its
 * own filesystem-safe run ID and exclusive file creation, so a same-day retry
 * cannot erase an earlier failed gate run. Every test stubs global fetch or
 * uses the mock provider and writes to a throwaway temp directory — no network,
 * no spend, no repo artifact.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runLiveEval } from "../eval-live.js";
import {
  createLiveRunIdBase,
  liveRunArtifactPath,
  writeLiveRunArtifact,
} from "../live-run-artifacts.js";

const ROOT = process.cwd();
const TSX_CLI = join(ROOT, "node_modules/tsx/dist/cli.mjs");
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "do-sift-live-identity-"));
  tempDirs.push(dir);
  return dir;
}

function artifactFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((entry) => entry.endsWith(".json"))
    .sort();
}

function liveArgs(dir: string, overrides: Record<string, unknown> = {}) {
  return {
    "opt-in": true,
    "owner-approval": true,
    provider: "openai-compat",
    "model-id": "test-model",
    "base-url": "https://model.example.test/v1",
    "api-key": "sk-test-not-a-real-key-000000000000",
    "terms-accepted-at": "2026-12-16",
    "sources-entry": "plan-124-test",
    "output-dir": dir,
    ...overrides,
  } as never;
}

function stubCitations(choose: (evidenceIds: string[]) => string[], text?: string): void {
  vi.stubGlobal("fetch", async (_input: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === "string" ? init.body : "";
    const evidenceIds = [...body.matchAll(/\\"id\\":\\"(ev-\d+)\\"/gu)].map(
      (match) => match[1] ?? "",
    );
    const draft = {
      blocks: [
        {
          kind: "paragraph",
          text: text ?? "FTS5 is an SQLite full-text search module.",
          citations: choose(evidenceIds),
        },
      ],
    };
    return new Response(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: JSON.stringify(draft) } }],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });
}

/** First run fails the gate on unresolved citations; the returned switch passes later runs. */
function stubFailingThenPassing(): () => void {
  let outcome: "fail" | "pass" = "fail";
  stubCitations((evidenceIds) => (outcome === "fail" ? ["ev-999"] : evidenceIds.slice(0, 1)));
  return () => {
    outcome = "pass";
  };
}

function readArtifact(dir: string, runId: string): { runId: string; passed: boolean } {
  return JSON.parse(readFileSync(join(dir, `${runId}.json`), "utf8")) as {
    runId: string;
    passed: boolean;
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("eval:live run identity (#317)", () => {
  it("keeps two same-moment runs of one model as separately readable files", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-16T10:15:30.123Z"));
    const dir = tempDir();
    const retryPasses = stubFailingThenPassing();

    const failing = await runLiveEval({}, liveArgs(dir));
    retryPasses();
    const passing = await runLiveEval({}, liveArgs(dir));

    expect(failing.passed).toBe(false);
    expect(passing.passed).toBe(true);
    expect(failing.runId).not.toBe(passing.runId);
    for (const artifact of [failing, passing]) {
      expect(artifact.runId).toMatch(
        /^live-run-openai-compat-test-model-20261216T101530123Z-[0-9a-f]{8}$/u,
      );
    }

    expect(artifactFiles(dir)).toEqual([`${failing.runId}.json`, `${passing.runId}.json`].sort());
    expect(readArtifact(dir, failing.runId)).toMatchObject({
      runId: failing.runId,
      passed: false,
    });
    expect(readArtifact(dir, passing.runId)).toMatchObject({
      runId: passing.runId,
      passed: true,
    });
  });

  it("names the CLI artifact with the run ID the artifact carries", () => {
    const dir = tempDir();
    const result = spawnSync(
      process.execPath,
      [
        TSX_CLI,
        join(ROOT, "scripts/eval-live.ts"),
        "--mock-provider",
        "--opt-in",
        "--owner-approval",
        "--terms-accepted-at",
        "2026-12-16",
        "--sources-entry",
        "plan-124-test",
        "--output-dir",
        dir,
      ],
      { cwd: ROOT, encoding: "utf8" },
    );

    expect(result.status, result.stderr).toBe(0);
    const files = artifactFiles(dir);
    expect(files).toHaveLength(1);
    const written = JSON.parse(readFileSync(join(dir, files[0] ?? ""), "utf8")) as {
      runId: string;
      providerMetadata: { provider: string; modelId: string };
    };
    const path = liveRunArtifactPath(written.runId, { defaultDir: dir });
    expect(existsSync(path)).toBe(true);
    expect(path.endsWith(`/${written.runId}.json`)).toBe(true);
    expect(result.stdout).toContain(`artifact written to ${path}`);
    expect(written.providerMetadata).toMatchObject({
      provider: "mock-openai",
      modelId: "mock-model-v1",
    });
  });

  it("retries a filename collision with a fresh suffix and never truncates", () => {
    const dir = tempDir();
    const runIdBase = createLiveRunIdBase({
      provider: "openai-compat",
      modelId: "vendor/model@2026-1",
      executedAtUtc: "2026-12-16T10:15:30.123Z",
    });
    const artifact = { runId: `${runIdBase}-aaaaaaaa`, passed: false };
    const location = { defaultDir: dir };
    const rebuild = (runId: string) => ({ ...artifact, runId });

    const first = writeLiveRunArtifact({ artifact, rebuild, runIdBase, location });
    const second = writeLiveRunArtifact({ artifact, rebuild, runIdBase, location });

    expect(first.path).toBe(join(dir, `${artifact.runId}.json`));
    expect(second.artifact.runId).not.toBe(first.artifact.runId);
    expect(second.path).toBe(join(dir, `${second.artifact.runId}.json`));
    expect(readFileSync(first.path, "utf8")).toContain(`"runId": "${artifact.runId}"`);
    expect(readFileSync(second.path, "utf8")).toContain(`"runId": "${second.artifact.runId}"`);
    expect(artifactFiles(dir)).toHaveLength(2);
  });

  it("keeps concurrent writers with a vendor/model slug flat and distinct", async () => {
    const dir = tempDir();
    stubCitations((evidenceIds) => evidenceIds.slice(0, 1));
    const args = liveArgs(dir, { "model-id": "vendor/model@2026-1" });

    const [one, two] = await Promise.all([runLiveEval({}, args), runLiveEval({}, args)]);

    expect(one.runId).not.toBe(two.runId);
    expect(one.passed).toBe(true);
    expect(two.passed).toBe(true);
    expect(one.providerMetadata.modelId).toBe("vendor/model@2026-1");
    expect(two.providerMetadata.modelId).toBe("vendor/model@2026-1");
    for (const runId of [one.runId, two.runId]) {
      expect(runId).not.toContain("/");
      expect(runId).toMatch(/^live-run-openai-compat-vendor-model-2026-1-/u);
    }

    const entries = readdirSync(dir);
    expect(entries.sort()).toEqual([`${one.runId}.json`, `${two.runId}.json`].sort());
    for (const entry of entries) expect(statSync(join(dir, entry)).isFile()).toBe(true);
  });

  it("still refuses without opt-in and writes nothing", async () => {
    const dir = tempDir();
    const artifact = await runLiveEval({}, liveArgs(dir, { "opt-in": false }));

    expect(artifact.passed).toBe(false);
    expect(artifact.refusalReason).toContain("Explicit opt-in is required");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("still redacts secrets from recorded completion text", async () => {
    const dir = tempDir();
    stubCitations(
      (evidenceIds) => evidenceIds.slice(0, 1),
      "Key sk-abcdefghijklmnopqrstuvwx and header Bearer abcdef123456.",
    );

    const artifact = await runLiveEval({}, liveArgs(dir));

    const recorded = artifact.caseMetadata.map((c) => c.rawCompletionText).join(" ");
    expect(recorded).toContain("[REDACTED]");
    expect(recorded).not.toContain("sk-abcdefghijklmnopqrstuvwx");
    expect(recorded).not.toContain("Bearer abcdef123456");
    const onDisk = artifactFiles(dir)
      .map((entry) => readFileSync(join(dir, entry), "utf8"))
      .join(" ");
    expect(onDisk).not.toContain("sk-abcdefghijklmnopqrstuvwx");
    expect(onDisk).not.toContain("Bearer abcdef123456");
  });

  it("keeps an explicit --output path verbatim and overwrites it", async () => {
    const dir = tempDir();
    const output = join(dir, "scratch-run.json");
    writeFileSync(output, "stale content\n", "utf8");
    stubCitations((evidenceIds) => evidenceIds.slice(0, 1));
    const args = liveArgs(dir, { output });
    delete (args as Record<string, unknown>)["output-dir"];

    const artifact = await runLiveEval({}, args);

    expect(existsSync(output)).toBe(true);
    expect(readFileSync(output, "utf8")).not.toContain("stale content");
    const onDisk = JSON.parse(readFileSync(output, "utf8")) as { runId: string };
    expect(onDisk.runId).toBe(artifact.runId);
    expect(readdirSync(dir)).toEqual(["scratch-run.json"]);
  });
});
