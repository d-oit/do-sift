import { readFileSync } from "node:fs";
import { basename } from "node:path";

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const RELEASE_BRANCH_PATTERN = /^release\/v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const AUTOMATION_AUTHOR = "github-actions[bot]";

export class FactsError extends Error {
  override name = "FactsError";
}

interface PullRequestFact {
  number: number;
  baseRefName: string;
  headRefName: string;
  headRepository: string | null;
  author: string | null;
}

export interface ReleasePullRequestPlan {
  branch: string | null;
  existingPullRequest: number | null;
  closePullRequests: number[];
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new FactsError(`${label} is not an object`);
  }
  return value as Record<string, unknown>;
}

function parsePullRequests(value: unknown): PullRequestFact[] {
  if (!Array.isArray(value)) throw new FactsError("pull request response is not an array");
  const numbers = new Set<number>();
  return value.map((entry, index) => {
    const row = record(entry, `pull request ${index}`);
    const rawNumber = row.number;
    if (typeof rawNumber !== "number" || !Number.isSafeInteger(rawNumber) || rawNumber < 1) {
      throw new FactsError(`pull request ${index} has an invalid number`);
    }
    const number = rawNumber;
    const baseRefName = row.baseRefName;
    const headRefName = row.headRefName;
    if (typeof baseRefName !== "string" || typeof headRefName !== "string") {
      throw new FactsError(`pull request ${number} has an invalid branch identity`);
    }
    const headRepository =
      row.headRepository === null
        ? null
        : record(row.headRepository, `pull request ${number} head repository`).nameWithOwner;
    if (headRepository !== null && typeof headRepository !== "string") {
      throw new FactsError(`pull request ${number} has an invalid head repository`);
    }
    const author =
      row.author === null ? null : record(row.author, `pull request ${number} author`).login;
    if (author !== null && typeof author !== "string") {
      throw new FactsError(`pull request ${number} has an invalid author`);
    }
    if (numbers.has(number)) throw new FactsError(`duplicate pull request number ${number}`);
    numbers.add(number);
    return {
      number,
      baseRefName,
      headRefName,
      headRepository,
      author,
    };
  });
}

/** Plan changes only for this repository's bot-owned release PRs based on main. */
export function planReleasePullRequests(
  rawPullRequests: unknown,
  repo: string,
  version: string | null,
): ReleasePullRequestPlan {
  if (!REPO_PATTERN.test(repo))
    throw new FactsError(`repository ${JSON.stringify(repo)} is not OWNER/NAME`);
  if (version !== null && !VERSION_PATTERN.test(version)) {
    throw new FactsError(`version ${JSON.stringify(version)} is not MAJOR.MINOR.PATCH`);
  }

  const branch = version === null ? null : `release/v${version}`;
  const closePullRequests: number[] = [];
  const matching: number[] = [];
  for (const pullRequest of parsePullRequests(rawPullRequests)) {
    const automationOwned =
      pullRequest.author === AUTOMATION_AUTHOR &&
      pullRequest.headRepository === repo &&
      pullRequest.baseRefName === "main" &&
      RELEASE_BRANCH_PATTERN.test(pullRequest.headRefName);
    if (!automationOwned) continue;
    if (branch !== null && pullRequest.headRefName === branch) matching.push(pullRequest.number);
    else closePullRequests.push(pullRequest.number);
  }
  if (matching.length > 1) throw new FactsError(`multiple bot release PRs target ${branch}`);
  closePullRequests.sort((left, right) => left - right);
  return {
    branch,
    existingPullRequest: matching[0] ?? null,
    closePullRequests,
  };
}

function nextOption(pending: readonly (string | undefined)[]): {
  key: string;
  value: string;
  tail: readonly (string | undefined)[];
} {
  const [key, value, ...tail] = pending;
  if (key === undefined || !key.startsWith("--") || value === undefined || value.startsWith("--")) {
    throw new FactsError("options must be --name value pairs");
  }
  return { key, value, tail };
}

function parseOptions(argv: readonly string[]): Map<string, string> {
  if (argv[0] !== "plan")
    throw new FactsError("usage: release-pr.ts plan --repo OWNER/NAME --version X.Y.Z|''");
  const options = new Map<string, string>();
  let pending: readonly (string | undefined)[] = argv.slice(1);
  while (pending.length > 0) {
    const { key, value, tail } = nextOption(pending);
    if (options.has(key)) throw new FactsError(`option ${key} was repeated`);
    if (key !== "--repo" && key !== "--version") throw new FactsError(`unknown option ${key}`);
    options.set(key, value);
    pending = tail;
  }
  if (!options.has("--repo") || !options.has("--version")) {
    throw new FactsError("--repo and --version are required");
  }
  return options;
}

function cli(argv: readonly string[]): number {
  try {
    const options = parseOptions(argv);
    const rawPullRequests = JSON.parse(readFileSync(0, "utf8")) as unknown;
    const plan = planReleasePullRequests(
      rawPullRequests,
      options.get("--repo") ?? "",
      (options.get("--version") ?? "") || null,
    );
    console.log(JSON.stringify(plan));
    return 0;
  } catch (error) {
    console.error(`release-pr: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const entry = process.argv.at(1);
if (entry !== undefined && ["release-pr.ts", "release-pr.js"].includes(basename(entry))) {
  process.exitCode = cli(process.argv.slice(2));
}
