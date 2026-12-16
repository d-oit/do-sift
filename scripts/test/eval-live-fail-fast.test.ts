/**
 * eval:live fail-fast contract (plan 105, issue #221): a model call that fails
 * with an authentication or provider error stops the run at once and writes no
 * artifact. Citation failures are a scoring outcome, not a call failure, and
 * keep the existing gate behavior. Every test stubs global fetch — no network,
 * no spend, no repo artifact.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runLiveEval } from "../eval-live.js";

type FetchCall = { url: string; init: RequestInit | undefined };

const tempDirs: string[] = [];

function tempOutput(): string {
  const dir = mkdtempSync(join(tmpdir(), "do-sift-eval-live-"));
  tempDirs.push(dir);
  return join(dir, "run.json");
}

function liveArgs(output: string): Parameters<typeof runLiveEval>[1] {
  return {
    "opt-in": true,
    "owner-approval": true,
    provider: "openai-compat",
    "model-id": "test-model",
    "base-url": "https://model.example.test/v1",
    "api-key": "sk-test-not-a-real-key-000000000000",
    "terms-accepted-at": "2026-12-16",
    "sources-entry": "plan-105-test",
    output,
  } as never;
}

function stubFetch(handler: () => Promise<Response>): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return handler();
  });
  return calls;
}

function errorResponse(status: number): Response {
  return new Response(JSON.stringify({ error: { message: "provider failure" } }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function completion(citations: string[]): Response {
  const draft = {
    blocks: [
      {
        kind: "paragraph",
        text: "FTS5 is a full-text search module for SQLite.",
        citations,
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
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("eval:live provider fail-fast", () => {
  it("stops on the first authentication error and writes no output file", async () => {
    const output = tempOutput();
    const calls = stubFetch(async () => errorResponse(401));

    const result = await runLiveEval({}, liveArgs(output));

    expect(calls).toHaveLength(1);
    expect(existsSync(output)).toBe(false);
    expect(result.passed).toBe(false);
    expect(result.scores).toEqual([]);
    expect(result.caseMetadata).toEqual([]);
    expect(result.refusalReason).toContain("live-case-01");
    expect(result.refusalReason).toContain("HTTP 401");
  });

  it.each([
    [429, "rate-limited"],
    [500, "HTTP 500"],
  ])("stops on provider error HTTP %i and writes no output file", async (status, expected) => {
    const output = tempOutput();
    const calls = stubFetch(async () => errorResponse(status));

    const result = await runLiveEval({}, liveArgs(output));

    expect(calls).toHaveLength(1);
    expect(existsSync(output)).toBe(false);
    expect(result.passed).toBe(false);
    expect(result.scores).toEqual([]);
    expect(result.refusalReason).toContain("live-case-01");
    expect(result.refusalReason).toContain(expected);
  });

  it("stops on a transport failure and writes no output file", async () => {
    const output = tempOutput();
    const calls = stubFetch(async () => {
      throw new Error("connect ECONNREFUSED");
    });

    const result = await runLiveEval({}, liveArgs(output));

    expect(calls).toHaveLength(1);
    expect(existsSync(output)).toBe(false);
    expect(result.passed).toBe(false);
    expect(result.refusalReason).toContain("live-case-01");
    expect(result.refusalReason).toContain("transport failure");
  });

  it("stops mid-run on the first failed call and drops the partial result", async () => {
    const output = tempOutput();
    let responseNumber = 0;
    const calls = stubFetch(async () => {
      responseNumber++;
      return responseNumber === 1 ? completion(["ev-01"]) : errorResponse(401);
    });

    const result = await runLiveEval({}, liveArgs(output));

    expect(calls).toHaveLength(2);
    expect(existsSync(output)).toBe(false);
    expect(result.passed).toBe(false);
    expect(result.scores).toEqual([]);
    expect(result.caseMetadata).toEqual([]);
    expect(result.refusalReason).toContain("live-case-02");
    expect(result.refusalReason).toContain("HTTP 401");
  });

  it("keeps scoring completed calls with unresolved citations and writes the artifact", async () => {
    const output = tempOutput();
    const calls = stubFetch(async () => completion(["ev-999"]));

    const result = await runLiveEval({}, liveArgs(output));

    // 9 corpus cases, one of which has no passages and makes no model call.
    expect(calls).toHaveLength(8);
    expect(existsSync(output)).toBe(true);
    expect(result.passed).toBe(false);
    expect(result.scores).toHaveLength(9);
    // The no-passage abstention case needs no citation; every called case failed citations.
    expect(
      result.scores.every((score) => score.id === "live-case-08" || score.citationResolution === 0),
    ).toBe(true);
    const onDisk = JSON.parse(readFileSync(output, "utf8")) as typeof result;
    expect(onDisk.scores).toEqual(result.scores);
  });
});
