/**
 * Plan status index tests (plan 091, issue #255). The parser is pure over a
 * plan's text; the last test is a freshness gate: it fails when
 * `docs/plan-status.md` does not match what `npm run plan:status` would write,
 * so a plan status change cannot land unindexed.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildIndex, parsePlan, renderIndex } from "../plan-status.js";

describe("parsePlan", () => {
  it("reads a leading Status: line", () => {
    const entry = parsePlan(
      "091-plan-status-index.md",
      "# Plan 091 — generated index\n\nStatus: done (2026-12-05, PR #256 merged as 5f8bcfb). Owner: agent.\n",
    );
    expect(entry).toEqual({
      number: "091",
      file: "091-plan-status-index.md",
      title: "Plan 091 — generated index",
      status: "done",
    });
  });

  it("reads a bulleted status line", () => {
    const entry = parsePlan(
      "080-node-runtime-review-229.md",
      "# Plan 080 — review\n\n- Status: done.\n",
    );
    expect(entry.status).toBe("done");
  });

  it("reads a status from a sub-heading parenthetical", () => {
    const entry = parsePlan(
      "003-004-src-ans.md",
      "# Plan 003 — SRC slice\n\n## 003 SRC — search and evidence (in-progress)\n",
    );
    expect(entry.status).toBe("in-progress");
  });

  it("does not mistake an unrelated parenthetical for a status", () => {
    const entry = parsePlan(
      "088-macos.md",
      "# Plan 088 — consolidate macOS CI runner demand (PR #244)\n",
    );
    expect(entry.status).toBe("—");
  });

  it("keeps 'decided' qualifiers and drops detail after the first parenthesis", () => {
    const entry = parsePlan(
      "052-parquet.md",
      "# Plan 052 — Parquet\n\nStatus: decided — defer (2026-11-21, #155): no consumer.\n",
    );
    expect(entry.status).toBe("decided — defer");
  });
});

describe("renderIndex", () => {
  it("sorts newest first and links into plans/", () => {
    const text = renderIndex([
      { number: "001", file: "001-a.md", title: "A", status: "done" },
      { number: "002", file: "002-b.md", title: "B | pipe", status: "proposed" },
    ]);
    const lines = text.split("\n");
    const first = lines.findIndex((l) => l.includes("[002]"));
    const second = lines.findIndex((l) => l.includes("[001]"));
    expect(first).toBeGreaterThan(-1);
    expect(first).toBeLessThan(second);
    expect(text).toContain("[002](../plans/002-b.md)");
    expect(text).toContain("B \\| pipe");
  });
});

describe("generated index freshness", () => {
  it("docs/plan-status.md matches the plans it indexes", () => {
    const current = readFileSync("docs/plan-status.md", "utf8");
    expect(current).toBe(buildIndex());
  });
});
