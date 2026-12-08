import { describe, expect, it } from "vitest";
import { FactsError, planReleasePullRequests } from "../release-pr.js";

const REPO = "d-oit/do-sift";
const BOT = "github-actions[bot]";

function pullRequest(
  number: number,
  headRefName: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    number,
    baseRefName: "main",
    headRefName,
    headRepository: { nameWithOwner: REPO },
    author: { login: BOT },
    ...overrides,
  };
}

describe("release PR reconciliation plan", () => {
  it("preserves the current bot PR and closes only superseded bot release PRs", () => {
    const plan = planReleasePullRequests(
      [
        pullRequest(12, "release/v1.2.3"),
        pullRequest(13, "release/v1.2.4"),
        pullRequest(14, "release/v1.1.9", { author: { login: "maintainer" } }),
        pullRequest(15, "release/v1.1.8", { headRepository: { nameWithOwner: "fork/do-sift" } }),
        pullRequest(16, "release/v1.1.7", { baseRefName: "develop" }),
        pullRequest(17, "feature/cleanup"),
      ],
      REPO,
      "1.2.4",
    );

    expect(plan).toEqual({
      branch: "release/v1.2.4",
      existingPullRequest: 13,
      closePullRequests: [12],
    });
  });

  it("closes only bot-owned release PRs based on main when no version is eligible", () => {
    const plan = planReleasePullRequests(
      [pullRequest(3, "release/v0.2.0"), pullRequest(4, "release/v0.2.1")],
      REPO,
      null,
    );
    expect(plan).toEqual({ branch: null, existingPullRequest: null, closePullRequests: [3, 4] });
  });

  it("fails closed on malformed API data, invalid versions, and duplicate desired PRs", () => {
    expect(() => planReleasePullRequests({}, REPO, "1.2.3")).toThrow(FactsError);
    expect(() => planReleasePullRequests([], REPO, "1.2.3/../main")).toThrow(FactsError);
    expect(() =>
      planReleasePullRequests(
        [pullRequest(7, "release/v1.2.3"), pullRequest(8, "release/v1.2.3")],
        REPO,
        "1.2.3",
      ),
    ).toThrow(/multiple bot release PRs/);
  });
});
