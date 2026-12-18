/**
 * Daily budget caps in the packaged entrypoint (plan 115, BUD-02): env parsing,
 * paid-mode requirement, and composed-app cap refusal before a model call.
 */
import { describe, expect, it } from "vitest";
import type { FetchLike } from "@do-sift/safe-fetch";
import { parseEnvConfig } from "../src/config.js";
import { composeApp } from "../src/main.js";
import { BASE_ENV } from "./main-support.js";

const CAP_ENV = {
  DO_SIFT_DAILY_MAX_INPUT_TOKENS: "4000",
  DO_SIFT_DAILY_MAX_OUTPUT_TOKENS: "700",
  DO_SIFT_DAILY_MAX_SEARCH_CALLS: "10",
  DO_SIFT_DAILY_MAX_FETCHES: "10",
};

const OPENAI_ENV = {
  ...BASE_ENV,
  DO_SIFT_MODEL_PROVIDER: "openai-compat",
  DO_SIFT_MODEL_BASE_URL: "https://api.example.test/v1",
  DO_SIFT_MODEL_ID: "test-model",
  DO_SIFT_MODEL_TERMS_ACCEPTED_AT: "2026-11-03",
  DO_SIFT_MODEL_SOURCES_ENTRY: "Model providers — checked 2026-11-03",
  DO_SIFT_BYPASS_LIVE_EVAL_GATE: "1",
};

describe("daily budget caps parsing", () => {
  it("leaves caps unset by default", () => {
    expect(parseEnvConfig(BASE_ENV).budgetCaps).toBeUndefined();
  });

  it("parses all four caps when they are set together", () => {
    const config = parseEnvConfig({ ...BASE_ENV, ...CAP_ENV });
    expect(config.budgetCaps).toEqual({
      maxInputTokens: 4000,
      maxOutputTokens: 700,
      maxSearchCalls: 10,
      maxFetches: 10,
    });
  });

  it("rejects malformed, negative, and fractional caps instead of coercing them", () => {
    expect(() =>
      parseEnvConfig({ ...BASE_ENV, ...CAP_ENV, DO_SIFT_DAILY_MAX_INPUT_TOKENS: "lots" }),
    ).toThrow(/DO_SIFT_DAILY_MAX_INPUT_TOKENS must be a non-negative integer/u);
    expect(() =>
      parseEnvConfig({ ...BASE_ENV, ...CAP_ENV, DO_SIFT_DAILY_MAX_OUTPUT_TOKENS: "-1" }),
    ).toThrow(/DO_SIFT_DAILY_MAX_OUTPUT_TOKENS must be a non-negative integer/u);
    expect(() =>
      parseEnvConfig({ ...BASE_ENV, ...CAP_ENV, DO_SIFT_DAILY_MAX_SEARCH_CALLS: "1.5" }),
    ).toThrow(/DO_SIFT_DAILY_MAX_SEARCH_CALLS must be a non-negative integer/u);
    expect(() =>
      parseEnvConfig({ ...BASE_ENV, ...CAP_ENV, DO_SIFT_DAILY_MAX_FETCHES: "Infinity" }),
    ).toThrow(/DO_SIFT_DAILY_MAX_FETCHES must be a non-negative integer/u);
  });

  it("requires all four caps together", () => {
    expect(() => parseEnvConfig({ ...BASE_ENV, DO_SIFT_DAILY_MAX_INPUT_TOKENS: "4000" })).toThrow(
      /must be set together.*DO_SIFT_DAILY_MAX_OUTPUT_TOKENS/su,
    );
  });

  it("requires all four daily caps when a paid model is asserted", () => {
    const paid = {
      ...OPENAI_ENV,
      DO_SIFT_MODEL_PAID: "1",
      DO_SIFT_MODEL_PRICE_INPUT_PER_1M: "3",
      DO_SIFT_MODEL_PRICE_OUTPUT_PER_1M: "15",
    };
    expect(() => parseEnvConfig(paid)).toThrow(
      /DO_SIFT_MODEL_PAID=1 requires all daily budget caps.*DO_SIFT_DAILY_MAX_INPUT_TOKENS/su,
    );
    const config = parseEnvConfig({ ...paid, ...CAP_ENV });
    expect(config.budgetCaps).toEqual({
      maxInputTokens: 4000,
      maxOutputTokens: 700,
      maxSearchCalls: 10,
      maxFetches: 10,
    });
  });
});

describe("composeApp daily budget caps", () => {
  type ModelLog = { url: string; init?: RequestInit | undefined }[];

  function modelSeam(log: ModelLog): { fetchImpl: FetchLike } {
    const fetchImpl: FetchLike = async (url: string, init?: RequestInit) => {
      log.push({ url, init });
      const body = JSON.parse(String(init?.body)) as {
        messages?: Array<{ content?: string }>;
      };
      const content = body.messages?.[1]?.content ?? "";
      const ids = [
        ...new Set(
          content.split("\n").flatMap((line) => {
            try {
              const rec = JSON.parse(line) as { id?: unknown };
              return typeof rec.id === "string" ? [rec.id] : [];
            } catch {
              return [];
            }
          }),
        ),
      ].slice(0, 2);
      const envelope = {
        id: "chatcmpl-test-1",
        object: "chat.completion",
        created: 1758450000,
        model: "test-model",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({
                blocks: ids.map((id, i) => ({
                  kind: "paragraph",
                  text: `composed answer block ${i + 1}`,
                  citations: [id],
                })),
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      };
      return new Response(JSON.stringify(envelope), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    return { fetchImpl };
  }

  it("refuses a second answer with no model call once the daily token cap is spent", async () => {
    const log: ModelLog = [];
    const seam = modelSeam(log);
    const config = parseEnvConfig({
      ...OPENAI_ENV,
      DO_SIFT_DEV_BYPASS: "1",
      DO_SIFT_DEV_OWNER: "owner-a",
      DO_SIFT_DAILY_MAX_INPUT_TOKENS: "4000",
      DO_SIFT_DAILY_MAX_OUTPUT_TOKENS: "1000",
      DO_SIFT_DAILY_MAX_SEARCH_CALLS: "10",
      DO_SIFT_DAILY_MAX_FETCHES: "10",
    });
    const app = await composeApp(config, {
      dbUrl: ":memory:",
      port: 0,
      fetchImpl: seam.fetchImpl,
    });
    try {
      expect(app.runtime.budgets).toBeDefined();
      const base = `http://127.0.0.1:${app.port}`;
      const research = await fetch(`${base}/api/research`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "how does fts5 ranking work?" }),
      });
      expect(research.status).toBe(200);
      expect(await research.text()).toContain("event: done");

      const first = await fetch(`${base}/api/answer`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "how does fts5 ranking work?" }),
      });
      expect(first.status).toBe(200);
      await first.json();
      expect(log).toHaveLength(1);

      const second = await fetch(`${base}/api/answer`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "how does hybrid retrieval work?" }),
      });
      expect(second.status).toBe(200);
      const secondBody = (await second.json()) as {
        cached: boolean;
        degraded: boolean;
        evidenceOnly: boolean;
        degradationReason?: string;
        blocks?: unknown[];
        usage?: unknown;
      };
      expect(secondBody).toMatchObject({
        cached: false,
        degraded: true,
        evidenceOnly: true,
        degradationReason: "budget-exhausted",
      });
      expect(secondBody.blocks?.length).toBeGreaterThan(0);
      expect(secondBody.usage).toBeUndefined();
      expect(log).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it("returns a typed research SSE error with no stored evidence when the daily search cap is spent", async () => {
    const config = parseEnvConfig({
      ...BASE_ENV,
      DO_SIFT_DEV_BYPASS: "1",
      DO_SIFT_DEV_OWNER: "owner-a",
      ...CAP_ENV,
      DO_SIFT_DAILY_MAX_SEARCH_CALLS: "0",
    });
    const app = await composeApp(config, { dbUrl: ":memory:", port: 0 });
    try {
      const base = `http://127.0.0.1:${app.port}`;
      const research = await fetch(`${base}/api/research`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "how does fts5 ranking work?" }),
      });
      expect(research.status).toBe(200);
      const stream = await research.text();
      expect(stream).toContain("event: error");
      expect(stream).not.toContain("event: source");
      expect(stream).not.toContain("event: done");
      const dataLine = stream.split("\n").find((line) => line.startsWith("data: "));
      expect(JSON.parse(dataLine?.slice(6) ?? "{}")).toMatchObject({
        message: "daily budget exhausted",
        code: "budget-exhausted",
      });
      expect(await app.repositories.documents.list("owner-a")).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});
