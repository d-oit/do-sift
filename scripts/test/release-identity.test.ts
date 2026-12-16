import { describe, expect, it } from "vitest";
import {
  FactsError,
  Refusal,
  candidateReceipt,
  expectedAssets,
  receipt,
  requireMain,
  resolveRelease,
  verifyPublishedRelease,
  type GithubFacts,
  type RefFacts,
  type ReleaseInfo,
  type StatusFact,
  type WorkflowRunFact,
} from "../release-identity.js";

const REPO = "d-oit/do-sift";
const VERIFY_WORKFLOW = ".github/workflows/verify-release.yml";
const MAIN = "a".repeat(40);
const OLD = "b".repeat(40);
const TAG = "v0.2.0";

class FakeRefs implements RefFacts {
  refs = new Map<string, string>();
  versions = new Map<string, string>([
    [MAIN, "0.2.0"],
    [OLD, "0.1.0"],
  ]);
  commitOfRef(ref: string): string | null {
    return this.refs.get(ref) ?? null;
  }
  commitOfOid(oid: string): string | null {
    return oid === MAIN || oid === OLD ? oid : null;
  }
  versionAtCommit(sha: string): string | null {
    return this.versions.get(sha) ?? null;
  }
}

class FakeGithub implements GithubFacts {
  green = new Set<string>([MAIN]);
  releases = new Map<string, ReleaseInfo>();
  statusesByRef = new Map<string, StatusFact[]>();
  runs = new Map<string, WorkflowRunFact>();
  greenMainPush(sha: string): boolean {
    return this.green.has(sha);
  }
  release(tag: string): ReleaseInfo | null {
    return this.releases.get(tag) ?? null;
  }
  statuses(ref: string): StatusFact[] {
    return this.statusesByRef.get(ref) ?? [];
  }
  run(id: string): WorkflowRunFact {
    const run = this.runs.get(id);
    if (!run) throw new FactsError(`missing fixture run ${id}`);
    return run;
  }
}

function fixtures() {
  const refs = new FakeRefs();
  refs.refs.set("refs/heads/main", MAIN);
  const api = new FakeGithub();
  return { refs, api };
}

function dispatch(refs: RefFacts, api: GithubFacts, overrides: Record<string, string> = {}) {
  return resolveRelease(
    {
      repo: REPO,
      event: "workflow_dispatch",
      eventRef: "refs/heads/main",
      eventSha: MAIN,
      tag: TAG,
      candidateSha: MAIN,
      ...overrides,
    },
    refs,
    api,
  );
}

function release(tag = TAG, overrides: Partial<ReleaseInfo> = {}): ReleaseInfo {
  return {
    draft: false,
    prerelease: false,
    immutable: true,
    assets: expectedAssets(tag),
    ...overrides,
  };
}

function status(context: string, overrides: Partial<StatusFact> = {}): StatusFact {
  return {
    context,
    state: "success",
    creator: { login: "github-actions[bot]" },
    targetUrl: `https://github.com/${REPO}/actions/runs/42`,
    ...overrides,
  };
}

function run(overrides: Partial<WorkflowRunFact> = {}): WorkflowRunFact {
  return {
    conclusion: "success",
    event: "workflow_dispatch",
    path: ".github/workflows/release.yml",
    headSha: MAIN,
    headBranch: "main",
    ...overrides,
  };
}

describe("release identity resolution", () => {
  it("accepts a candidate only for the exact green current main and an absent tag", () => {
    const { refs, api } = fixtures();
    expect(dispatch(refs, api)).toEqual({ mode: "candidate", releaseSha: MAIN, releaseTag: TAG });
  });

  it("binds candidate tags to the payload VERSION", () => {
    const { refs, api } = fixtures();
    expect(() => dispatch(refs, api, { tag: "v0.1.0" })).toThrow(/does not match VERSION/);
  });

  it("rejects a stale candidate even when its old CI run succeeded", () => {
    const { refs, api } = fixtures();
    api.green.add(OLD);
    expect(() => dispatch(refs, api, { candidateSha: OLD })).toThrow(
      /not the dispatched main commit/,
    );
  });

  it("rejects a candidate without a successful main push run", () => {
    const { refs, api } = fixtures();
    api.green.clear();
    expect(() => dispatch(refs, api)).toThrow(/successful ci\.yml push run/);
  });

  it("rejects malformed candidate SHAs and tag names before querying them", () => {
    const { refs, api } = fixtures();
    expect(() => dispatch(refs, api, { candidateSha: "main" })).toThrow(Refusal);
    expect(() => dispatch(refs, api, { tag: "release/latest" })).toThrow(Refusal);
  });

  it("rejects a tag that points at a different candidate commit", () => {
    const { refs, api } = fixtures();
    refs.refs.set(`refs/tags/${TAG}`, OLD);
    expect(() => dispatch(refs, api)).toThrow(/peels to/);
  });

  it("requires a green current main even for a dry run", () => {
    const { refs, api } = fixtures();
    expect(
      resolveRelease(
        {
          repo: REPO,
          event: "workflow_dispatch",
          eventRef: "refs/heads/main",
          eventSha: MAIN,
          tag: "",
          candidateSha: "",
        },
        refs,
        api,
      ),
    ).toEqual({ mode: "dry-run", releaseSha: MAIN, releaseTag: "" });
    expect(() =>
      resolveRelease(
        {
          repo: REPO,
          event: "workflow_dispatch",
          eventRef: "refs/heads/release/test",
          eventSha: MAIN,
          tag: "",
          candidateSha: "",
        },
        refs,
        api,
      ),
    ).toThrow(Refusal);
  });

  it("fails closed when remote facts cannot be read", () => {
    const { refs, api } = fixtures();
    refs.commitOfRef = () => {
      throw new FactsError("remote unavailable");
    };
    expect(() => dispatch(refs, api)).toThrow(FactsError);
  });

  it("accepts tagged recovery only for an existing tag, immutable release, and verified receipt", () => {
    const { refs, api } = fixtures();
    refs.refs.set(`refs/tags/${TAG}`, MAIN);
    const input = {
      repo: REPO,
      event: "workflow_dispatch",
      eventRef: "refs/heads/main",
      eventSha: MAIN,
      tag: TAG,
      candidateSha: MAIN,
    };
    expect(() => resolveRelease(input, refs, api)).toThrow(
      /no verified immutable completion receipt/,
    );
    api.releases.set(TAG, release());
    api.statusesByRef.set(MAIN, [status(`release/verified/${TAG}`)]);
    api.runs.set("42", run({ path: VERIFY_WORKFLOW, event: "repository_dispatch" }));
    expect(resolveRelease(input, refs, api)).toEqual({
      mode: "recovery",
      releaseSha: MAIN,
      releaseTag: TAG,
    });
    expect(() => resolveRelease({ ...input, eventSha: OLD }, refs, api)).toThrow(/main is at/);
    api.releases.set(TAG, release(TAG, { immutable: false }));
    expect(() => resolveRelease(input, refs, api)).toThrow(/immutable/);
  });
});

describe("release completion and candidate receipts", () => {
  it("accepts only an immutable release with the exact asset set and successful release run receipt", () => {
    const { refs, api } = fixtures();
    refs.refs.set(`refs/tags/${TAG}`, MAIN);
    api.releases.set(TAG, release());
    api.statusesByRef.set(MAIN, [status(`release/verified/${TAG}`)]);
    api.runs.set("42", run({ path: VERIFY_WORKFLOW, event: "repository_dispatch", headSha: OLD }));
    expect(receipt(REPO, TAG, refs, api)).toBe(TAG);
    api.runs.set(
      "42",
      run({ path: VERIFY_WORKFLOW, event: "repository_dispatch", headBranch: "release/v0.2.0" }),
    );
    expect(receipt(REPO, TAG, refs, api)).toBeNull();
  });

  it("treats a missing release as absent and rejects mutable or differently asseted releases", () => {
    const { refs, api } = fixtures();
    refs.refs.set(`refs/tags/${TAG}`, MAIN);
    expect(receipt(REPO, TAG, refs, api)).toBeNull();
    api.releases.set(TAG, release(TAG, { immutable: false }));
    expect(() => receipt(REPO, TAG, refs, api)).toThrow(/mutable/);
    api.releases.set(TAG, release(TAG, { assets: new Set(["checksums.txt"]) }));
    expect(() => receipt(REPO, TAG, refs, api)).toThrow(/different asset set/);
  });

  it("validates the remote published tag's payload VERSION and successful main CI", () => {
    const { refs, api } = fixtures();
    refs.refs.set(`refs/tags/${TAG}`, MAIN);
    api.releases.set(TAG, release());
    expect(verifyPublishedRelease(REPO, TAG, refs, api)).toBe(MAIN);

    refs.refs.set(`refs/tags/${TAG}`, OLD);
    expect(() => verifyPublishedRelease(REPO, TAG, refs, api)).toThrow(/does not match VERSION/);
    refs.refs.set(`refs/tags/${TAG}`, MAIN);
    refs.versions.set(MAIN, "0.3.0");
    expect(() => verifyPublishedRelease(REPO, TAG, refs, api)).toThrow(/does not match VERSION/);
    refs.versions.set(MAIN, "0.2.0");
    api.green.clear();
    expect(() => verifyPublishedRelease(REPO, TAG, refs, api)).toThrow(
      /successful ci\.yml push run/,
    );

    api.green.add(MAIN);
    api.releases.set(TAG, release(TAG, { prerelease: true }));
    expect(() => verifyPublishedRelease(REPO, TAG, refs, api)).toThrow(/prerelease/);
  });

  it("does not let an older success override a newer pending receipt", () => {
    const { refs, api } = fixtures();
    refs.refs.set(`refs/tags/${TAG}`, MAIN);
    api.releases.set(TAG, release());
    api.statusesByRef.set(MAIN, [
      status(`release/verified/${TAG}`, { state: "pending" }),
      status(`release/verified/${TAG}`),
    ]);
    expect(receipt(REPO, TAG, refs, api)).toBeNull();
  });

  it("lets a newer failure supersede an earlier success", () => {
    const { refs, api } = fixtures();
    refs.refs.set(`refs/tags/${TAG}`, MAIN);
    api.releases.set(TAG, release());
    api.statusesByRef.set(MAIN, [
      status(`release/verified/${TAG}`, {
        state: "failure",
        targetUrl: `https://github.com/${REPO}/actions/runs/43`,
      }),
      status(`release/verified/${TAG}`, {
        targetUrl: `https://github.com/${REPO}/actions/runs/42`,
      }),
    ]);
    api.runs.set("42", run({ path: VERIFY_WORKFLOW, event: "repository_dispatch" }));
    expect(receipt(REPO, TAG, refs, api)).toBeNull();
  });

  it("lets a retry run own the final verdict after a delayed earlier run", () => {
    const { refs, api } = fixtures();
    refs.refs.set(`refs/tags/${TAG}`, MAIN);
    api.releases.set(TAG, release());
    const firstSuccess = status(`release/verified/${TAG}`, {
      targetUrl: `https://github.com/${REPO}/actions/runs/42`,
    });
    const retryPending = status(`release/verified/${TAG}`, {
      state: "pending",
      targetUrl: `https://github.com/${REPO}/actions/runs/43`,
    });
    api.runs.set("42", run({ path: VERIFY_WORKFLOW, event: "repository_dispatch" }));
    api.statusesByRef.set(MAIN, [retryPending, firstSuccess]);
    expect(receipt(REPO, TAG, refs, api)).toBeNull();

    api.statusesByRef.set(MAIN, [
      status(`release/verified/${TAG}`, {
        targetUrl: `https://github.com/${REPO}/actions/runs/43`,
      }),
      status(`release/verified/${TAG}`, {
        state: "failure",
        targetUrl: `https://github.com/${REPO}/actions/runs/42`,
      }),
    ]);
    api.runs.set("43", run({ path: VERIFY_WORKFLOW, event: "repository_dispatch" }));
    expect(receipt(REPO, TAG, refs, api)).toBe(TAG);
  });

  it("requires the receipt to come from the bot and exact successful release workflow", () => {
    const { refs, api } = fixtures();
    refs.refs.set(`refs/tags/${TAG}`, MAIN);
    api.releases.set(TAG, release());
    api.statusesByRef.set(MAIN, [
      status(`release/verified/${TAG}`, { creator: { login: "maintainer" } }),
    ]);
    expect(receipt(REPO, TAG, refs, api)).toBeNull();
    api.statusesByRef.set(MAIN, [status(`release/verified/${TAG}`)]);
    api.runs.set("42", run({ path: ".github/workflows/release.yml" }));
    expect(() => receipt(REPO, TAG, refs, api)).toThrow(FactsError);
    api.runs.set("42", run({ path: ".github/workflows/auto-release.yml" }));
    expect(() => receipt(REPO, TAG, refs, api)).toThrow(FactsError);
    api.runs.set("42", run({ path: VERIFY_WORKFLOW }));
    expect(() => receipt(REPO, TAG, refs, api)).toThrow(/not a repository_dispatch run/);
  });

  it("recognizes an exact successful or active candidate run for dispatch deduplication", () => {
    const { api } = fixtures();
    api.statusesByRef.set(MAIN, [status(`release/candidate/${TAG}`)]);
    api.runs.set("42", run());
    expect(candidateReceipt(REPO, MAIN, TAG, api)).toBe(true);
    api.runs.set("42", run({ headSha: OLD }));
    expect(candidateReceipt(REPO, MAIN, TAG, api)).toBe(false);
    api.statusesByRef.set(MAIN, [status(`release/candidate/${TAG}`, { state: "pending" })]);
    api.runs.set("42", run({ conclusion: null }));
    expect(candidateReceipt(REPO, MAIN, TAG, api)).toBe(true);
    api.runs.set("42", run({ conclusion: "failure" }));
    expect(candidateReceipt(REPO, MAIN, TAG, api)).toBe(false);
  });

  it("requires current main and a green CI run in requireMain", () => {
    const { refs, api } = fixtures();
    expect(() => requireMain(MAIN, refs, api)).not.toThrow();
    expect(() => requireMain(OLD, refs, api)).toThrow(Refusal);
  });
});
