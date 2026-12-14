/** Pure run-diff grouping over stored search runs (issue #271, plan 101). */
import { describe, expect, it } from "vitest";
import {
  RESEARCH_DIFF_SCHEMA_VERSION,
  ResearchDiffError,
  diffResearchRuns,
  type ResearchDiffRunInput,
} from "../src/index.js";

function run(
  requestId: string,
  docs: Array<[id: string, url: string, hash: string | null]>,
  status = "completed",
): ResearchDiffRunInput {
  return {
    request: {
      id: requestId,
      status,
      createdAt: "2026-10-02T10:00:00Z",
      completedAt: status === "completed" ? "2026-10-02T10:00:05Z" : null,
    },
    documents: docs.map(([id, canonicalUrl, contentHash]) => ({
      id,
      canonicalUrl,
      ...(contentHash === null ? {} : { contentHash }),
    })),
  };
}

describe("diffResearchRuns (#271)", () => {
  it("groups changed, unchanged, and unique URLs with stable counts", () => {
    // A: changed URL, unchanged URL, unique-to-A URL; B adds a URL
    const a = run("req-a", [
      ["d1", "https://a.test/changed", "h1"],
      ["d2", "https://a.test/same", "h2"],
      ["d3", "https://a.test/only-a", "h3"],
    ]);
    const b = run("req-b", [
      ["d4", "https://a.test/changed", "h1-v2"],
      ["d5", "https://a.test/same", "h2"],
      ["d6", "https://b.test/added", "h6"],
    ]);
    const result = diffResearchRuns(a, b);
    expect(result.schemaVersion).toBe(RESEARCH_DIFF_SCHEMA_VERSION);
    expect(result.counts).toEqual({
      added: 1,
      absentFromSecondRun: 1,
      changed: 1,
      unchanged: 1,
      unknown: 0,
    });
    expect(result.added[0]?.url).toBe("https://b.test/added");
    expect(result.absentFromSecondRun[0]?.url).toBe("https://a.test/only-a");
    expect(result.changed[0]?.url).toBe("https://a.test/changed");
    expect(result.changed[0]?.from[0]?.contentHash).toBe("h1");
    expect(result.changed[0]?.to[0]?.contentHash).toBe("h1-v2");
    expect(result.unchanged[0]?.url).toBe("https://a.test/same");
  });

  it("reverses direction: swapped runs swap added and absent groups", () => {
    const a = run("req-a", [["d1", "https://a.test/x", "h1"]]);
    const b = run("req-b", [["d2", "https://b.test/y", "h2"]]);
    const forward = diffResearchRuns(a, b);
    const reverse = diffResearchRuns(b, a);
    expect(forward.counts.added).toBe(1);
    expect(forward.counts.absentFromSecondRun).toBe(1);
    expect(reverse.counts.added).toBe(1);
    expect(reverse.counts.absentFromSecondRun).toBe(1);
    expect(reverse.added[0]?.url).toBe("https://a.test/x");
    expect(reverse.absentFromSecondRun[0]?.url).toBe("https://b.test/y");
  });

  it("reports identical runs as all unchanged", () => {
    const a = run("req-a", [
      ["d1", "https://a.test/x", "h1"],
      ["d2", "https://a.test/y", "h2"],
    ]);
    const result = diffResearchRuns(a, a);
    expect(result.counts).toEqual({
      added: 0,
      absentFromSecondRun: 0,
      changed: 0,
      unchanged: 2,
      unknown: 0,
    });
  });

  it("produces stable JSON under shuffled document insertion order", () => {
    const a = run("req-a", [
      ["d1", "https://a.test/x", "h1"],
      ["d2", "https://a.test/y", "h2"],
      ["d3", "https://a.test/z", "h3"],
    ]);
    const shuffled = run("req-a", [
      ["d3", "https://a.test/z", "h3"],
      ["d1", "https://a.test/x", "h1"],
      ["d2", "https://a.test/y", "h2"],
    ]);
    expect(JSON.stringify(diffResearchRuns(a, shuffled))).toBe(
      JSON.stringify(diffResearchRuns(a, a)),
    );
  });

  it("keeps duplicate URLs out of guesses: multiple versions land in unknown", () => {
    const a = run("req-a", [["d1", "https://a.test/x", "h1"]]);
    const b = run("req-b", [
      ["d2", "https://a.test/x", "h1"],
      ["d3", "https://a.test/x", "h1-v2"],
    ]);
    const result = diffResearchRuns(a, b);
    expect(result.counts.unknown).toBe(1);
    expect(result.unknown[0]?.to).toHaveLength(2);
    expect(result.counts.changed).toBe(0);
    expect(result.counts.unchanged).toBe(0);
  });

  it("classifies missing hashes as unknown, never as changed", () => {
    const a = run("req-a", [["d1", "https://a.test/x", null]]);
    const b = run("req-b", [["d2", "https://a.test/x", "h2"]]);
    const result = diffResearchRuns(a, b);
    expect(result.counts.unknown).toBe(1);
    expect(result.unknown[0]?.from[0]?.contentHash).toBeNull();
    expect(result.counts.changed).toBe(0);
  });

  it("flags failed and empty runs instead of implying deletion", () => {
    const failed = run("req-a", [], "failed");
    const b = run("req-b", [["d2", "https://a.test/x", "h2"]]);
    const result = diffResearchRuns(failed, b);
    expect(result.from.complete).toBe(false);
    expect(result.from.status).toBe("failed");
    expect(result.counts.absentFromSecondRun).toBe(0);
    expect(result.counts.added).toBe(1);

    const empty = run("req-c", []);
    const flagged = diffResearchRuns(empty, b);
    expect(flagged.from.complete).toBe(true); // completed with no rows is a real run
    expect(flagged.counts.added).toBe(1);
  });

  it("rejects empty request ids without touching storage", () => {
    expect(() =>
      diffResearchRuns(run("", [["d1", "https://a.test/x", "h1"]]), run("req-b", [])),
    ).toThrow(ResearchDiffError);
  });
});
