/**
 * Advisory failure summary tests (#222). Pure functions: redaction, advisory
 * framing, and honest behavior when no log was captured.
 */
import { describe, expect, it } from "vitest";
import { sanitizeLog, summarizeFailure } from "../ci-summary.js";

describe("sanitizeLog", () => {
  it("redacts credential-looking assignments and CLI flags", () => {
    const out = sanitizeLog(
      [
        "npm run verify",
        "OPENROUTER_API_KEY=sk-or-v1-abc123",
        "  --api-key sk-or-v1-abc123",
        "  token: hunter2",
        "Authorization: Bearer sk-real-token-456",
        "Error: things broke",
      ].join("\n"),
    );
    expect(out).not.toContain("sk-or-v1-abc123");
    expect(out).not.toContain("hunter2");
    // The scheme must not survive either — `Authorization: Bearer` alone
    // would still prove a header was present while leaking nothing, but the
    // token after it must be gone (review finding, PR #232).
    expect(out).not.toContain("sk-real-token-456");
    expect(out).not.toContain("Bearer");
    expect(out).toContain("Error: things broke");
  });

  it("keeps the tail and caps the excerpt size", () => {
    const long = Array.from({ length: 200 }, (_, i) => `line-${i}`).join("\n");
    const out = sanitizeLog(long, 40, 4000);
    expect(out).toContain("line-199");
    expect(out).not.toContain("line-0\n");
    expect(out.length).toBeLessThanOrEqual(4000);
  });
});

describe("summarizeFailure", () => {
  it("always frames the classification as advisory", () => {
    const out = summarizeFailure({
      job: "check",
      step: "npm run verify",
      log: "AssertionError: boom",
    });
    expect(out).toContain("advisory: true");
    expect(out).toContain("never a verdict");
  });

  it("classifies a test regression from the sanitized excerpt", () => {
    const out = summarizeFailure({
      job: "check",
      step: "npm run verify",
      log: "FAIL tests/unit/x.test.ts\nAssertionError: expected 1 to be 2",
    });
    expect(out).toContain("`test-regression`");
    expect(out).toContain("never retry a deterministic test failure");
  });

  it("classifies a native install failure", () => {
    const out = summarizeFailure({
      job: "check",
      step: "npm ci",
      log: "prebuild-install http 404 onnxruntime-node cuda download failed",
    });
    expect(out).toContain("`native-install`");
  });

  it("is honest when no log was captured", () => {
    const out = summarizeFailure({ job: "check", step: "npm run verify" });
    expect(out).toContain("no step output was captured");
    expect(out).toContain("advisory: true");
  });

  it("redacts credentials before classification output", () => {
    const out = summarizeFailure({
      job: "check",
      step: "npm run verify",
      log: "OPENROUTER_API_KEY=sk-or-v1-abc123\nAssertionError: boom",
    });
    expect(out).not.toContain("sk-or-v1-abc123");
    expect(out).toContain("`test-regression`");
  });
});
