/**
 * Read-only control-plane facts for release candidates and recovery.
 * Workflow source is checked independently from the exact payload SHA. No
 * command in this module creates tags, releases, or publication artifacts.
 */
import { spawnSync } from "node:child_process";
import { basename } from "node:path";

const MAIN_REF = "refs/heads/main";
const TAG_REF_PREFIX = "refs/tags/";
const RELEASE_WORKFLOW = ".github/workflows/release.yml";
const RELEASE_VERIFICATION_WORKFLOW = ".github/workflows/verify-release.yml";
const VERIFIED_BY = "github-actions[bot]";
const RELEASE_STATUS_PREFIX = "release/verified/";
const CANDIDATE_STATUS_PREFIX = "release/candidate/";
const TAG_PATTERN = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const RUN_URL_PATTERN = /^https:\/\/[^/]+\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)$/;

export class FactsError extends Error {
  override name = "FactsError";
}

export class Refusal extends Error {
  override name = "Refusal";
}

export interface RefFacts {
  commitOfRef(ref: string): string | null;
  commitOfOid(oid: string): string | null;
  versionAtCommit(sha: string): string | null;
}

export interface ReleaseInfo {
  draft: boolean;
  prerelease: boolean;
  immutable: boolean;
  assets: ReadonlySet<string>;
}

export interface StatusFact {
  context: string;
  state: string;
  creator: { login: string } | null;
  targetUrl: string | null;
}

export interface WorkflowRunFact {
  conclusion: string | null;
  event: string | null;
  path: string | null;
  headSha: string | null;
  headBranch: string | null;
}

export interface GithubFacts {
  greenMainPush(sha: string): boolean;
  release(tag: string): ReleaseInfo | null;
  statuses(ref: string): StatusFact[];
  run(id: string): WorkflowRunFact;
}

export interface ResolveInput {
  repo: string;
  event: string;
  eventRef: string;
  eventSha: string;
  tag: string;
  candidateSha: string;
}

export interface ReleaseIdentity {
  mode: "dry-run" | "candidate" | "recovery";
  releaseSha: string;
  releaseTag: string;
}

function requireRepo(repo: string): void {
  if (!REPO_PATTERN.test(repo))
    throw new Refusal(`repository ${JSON.stringify(repo)} is not OWNER/NAME`);
}

function requireTag(tag: string): void {
  if (!TAG_PATTERN.test(tag))
    throw new Refusal(`tag ${JSON.stringify(tag)} is not vMAJOR.MINOR.PATCH`);
}

function requireSha(sha: string, label: string): void {
  if (!SHA_PATTERN.test(sha)) throw new Refusal(`${label} is not a full 40-hexadecimal commit SHA`);
}
function requirePayloadVersion(refs: RefFacts, sha: string, tag: string): void {
  const version = refs.versionAtCommit(sha);
  if (version === null) throw new FactsError(`${sha} has no readable VERSION file`);
  if (version !== tag.slice(1)) {
    throw new Refusal(`tag ${tag} does not match VERSION ${JSON.stringify(version)} at ${sha}`);
  }
}

function setEquals(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every((item) => right.has(item));
}

/** The exact public GitHub Release asset names recorded by the current runbook. */
export function expectedAssets(tag: string): ReadonlySet<string> {
  requireTag(tag);
  const version = tag.slice(1);
  return new Set([`do-sift-${tag}-src.tar.gz`, `sbom-cdx-${version}.json`, "sha256sums.txt"]);
}

function matchingStatus(statuses: readonly StatusFact[], context: string): StatusFact | null {
  // The API orders commit statuses newest first. A newer pending/failure must
  // supersede an older success rather than being hidden by it.
  return statuses.find((status) => status.context === context) ?? null;
}

function runIdFromStatus(repo: string, targetUrl: string | null, context: string): string {
  if (targetUrl === null) throw new FactsError(`status ${context} carries no target_url`);
  const match = RUN_URL_PATTERN.exec(targetUrl);
  const runId = match?.at(2);
  if (!match || match[1] !== repo || runId === undefined) {
    throw new FactsError(
      `status ${context} targets ${JSON.stringify(targetUrl)}, not a run of ${repo}`,
    );
  }
  return runId;
}

function botSuccess(status: StatusFact | null): status is StatusFact {
  return status !== null && status.state === "success" && status.creator?.login === VERIFIED_BY;
}

function validateReceiptRun(
  repo: string,
  status: StatusFact,
  context: string,
  api: GithubFacts,
  expectedWorkflow: string,
): WorkflowRunFact | null {
  const run = api.run(runIdFromStatus(repo, status.targetUrl, context));
  if (run.conclusion !== "success") return null;
  if (run.path !== expectedWorkflow) {
    throw new FactsError(
      `status ${context} targets ${JSON.stringify(run.path)}, not ${expectedWorkflow}`,
    );
  }
  if (run.event !== "repository_dispatch") {
    throw new FactsError(
      `status ${context} targets ${JSON.stringify(run.event)}, not a repository_dispatch run`,
    );
  }
  return run;
}

/** Classify the GitHub Release without allowing a tag or asset repair. */
export function validateExistingRelease(api: GithubFacts, tag: string): "absent" | "reusable" {
  requireTag(tag);
  const release = api.release(tag);
  if (release === null) return "absent";
  if (release.draft) throw new Refusal(`release ${tag} is a draft`);
  if (release.prerelease) throw new Refusal(`release ${tag} is a prerelease`);
  if (!release.immutable)
    throw new Refusal(`release ${tag} is mutable; an immutable release is required`);
  const expected = expectedAssets(tag);
  if (!setEquals(release.assets, expected)) {
    const missing = [...expected].filter((name) => !release.assets.has(name)).sort();
    const extra = [...release.assets].filter((name) => !expected.has(name)).sort();
    throw new Refusal(
      `release ${tag} carries a different asset set (missing: ${missing.join(", ") || "none"}; extra: ${extra.join(", ") || "none"})`,
    );
  }
  return "reusable";
}

/** Resolve only workflow_dispatch inputs; every mode requires current green main. */
export function resolveRelease(
  input: ResolveInput,
  refs: RefFacts,
  api: GithubFacts,
): ReleaseIdentity {
  requireRepo(input.repo);
  if (input.event !== "workflow_dispatch") {
    throw new Refusal(`event ${JSON.stringify(input.event)} is not a release trigger`);
  }
  if (input.eventRef !== MAIN_REF) {
    throw new Refusal(
      `a release dispatch must run on ${MAIN_REF}, not ${JSON.stringify(input.eventRef)}`,
    );
  }
  if (input.tag !== "") requireTag(input.tag);
  if (input.candidateSha !== "") requireSha(input.candidateSha, "the requested release commit");
  requireMain(input.eventSha, refs, api);

  if (input.tag !== "") {
    const peeled = refs.commitOfRef(`${TAG_REF_PREFIX}${input.tag}`);
    if (peeled === null) {
      if (input.candidateSha === "")
        throw new Refusal(`tag ${input.tag} does not exist; recovery cannot invent it`);
      if (input.candidateSha !== input.eventSha) {
        throw new Refusal(
          `candidate ${input.candidateSha} is not the dispatched main commit ${input.eventSha}`,
        );
      }
      requirePayloadVersion(refs, input.candidateSha, input.tag);
      return { mode: "candidate", releaseSha: input.candidateSha, releaseTag: input.tag };
    }
    if (input.candidateSha !== "" && peeled !== input.candidateSha) {
      throw new Refusal(
        `tag ${input.tag} peels to ${peeled}, not the requested commit ${input.candidateSha}`,
      );
    }
    requirePayloadVersion(refs, peeled, input.tag);
    if (receipt(input.repo, input.tag, refs, api) !== input.tag) {
      throw new Refusal(`release ${input.tag} has no verified immutable completion receipt`);
    }
    return { mode: "recovery", releaseSha: peeled, releaseTag: input.tag };
  }

  if (input.candidateSha !== "") throw new Refusal("a candidate SHA requires a version tag");
  return { mode: "dry-run", releaseSha: input.eventSha, releaseTag: "" };
}

/** Verify a published release from trusted workflow code before recording its receipt. */
export function verifyPublishedRelease(
  repo: string,
  tag: string,
  refs: RefFacts,
  api: GithubFacts,
): string {
  requireRepo(repo);
  requireTag(tag);
  const peeled = refs.commitOfRef(`${TAG_REF_PREFIX}${tag}`);
  if (peeled === null) throw new Refusal(`tag ${tag} does not exist`);
  requirePayloadVersion(refs, peeled, tag);
  if (!api.greenMainPush(peeled)) {
    throw new Refusal(`${peeled} has no successful ci.yml push run on main`);
  }
  if (validateExistingRelease(api, tag) !== "reusable") {
    throw new Refusal(`release ${tag} is absent or incomplete`);
  }
  return peeled;
}

/** Pass only for a full SHA that is both current origin/main and green on ci.yml. */
export function requireMain(sha: string, refs: RefFacts, api: GithubFacts): void {
  requireSha(sha, "the candidate commit");
  const head = refs.commitOfRef(MAIN_REF);
  if (head === null) throw new FactsError(`${MAIN_REF} does not resolve`);
  if (head !== sha) throw new Refusal(`main is at ${head}, not the candidate ${sha}`);
  if (!api.greenMainPush(sha))
    throw new Refusal(`${sha} has no successful ci.yml push run on main`);
}

/** Return the tag only when its immutable Release, tag commit, and bot receipt agree. */
export function receipt(
  repo: string,
  tag: string,
  refs: RefFacts,
  api: GithubFacts,
): string | null {
  requireRepo(repo);
  requireTag(tag);
  const commit = refs.commitOfRef(`${TAG_REF_PREFIX}${tag}`);
  if (commit === null) return null;
  requirePayloadVersion(refs, commit, tag);
  if (validateExistingRelease(api, tag) !== "reusable") return null;
  const context = `${RELEASE_STATUS_PREFIX}${tag}`;
  const status = matchingStatus(api.statuses(commit), context);
  if (!botSuccess(status)) return null;
  const run = validateReceiptRun(repo, status, context, api, RELEASE_VERIFICATION_WORKFLOW);
  return run !== null &&
    run.headBranch === "main" &&
    run.headSha !== null &&
    SHA_PATTERN.test(run.headSha)
    ? tag
    : null;
}

/** Detect an active or completed candidate for this exact SHA/tag pair. */
export function candidateReceipt(
  repo: string,
  sha: string,
  tag: string,
  api: GithubFacts,
): boolean {
  requireRepo(repo);
  requireSha(sha, "the candidate commit");
  requireTag(tag);
  const context = `${CANDIDATE_STATUS_PREFIX}${tag}`;
  const status = matchingStatus(api.statuses(sha), context);
  if (
    status === null ||
    (status.state !== "pending" && status.state !== "success") ||
    status.creator?.login !== VERIFIED_BY
  ) {
    return false;
  }
  const run = api.run(runIdFromStatus(repo, status.targetUrl, context));
  if (run.path !== RELEASE_WORKFLOW) {
    throw new FactsError(
      `status ${context} targets ${JSON.stringify(run.path)}, not ${RELEASE_WORKFLOW}`,
    );
  }
  if (run.event !== "workflow_dispatch") {
    throw new FactsError(
      `status ${context} targets ${JSON.stringify(run.event)}, not a workflow_dispatch run`,
    );
  }
  return (
    (run.conclusion === null || run.conclusion === "success") &&
    run.headSha === sha &&
    run.headBranch === "main"
  );
}

class GitRefs implements RefFacts {
  private readonly remote: string;
  private readonly root: string;

  constructor(remote: string, root: string) {
    this.remote = remote;
    this.root = root;
    if (!remote || remote.startsWith("-")) throw new Refusal("invalid git remote");
  }

  commitOfRef(ref: string): string | null {
    if (ref !== MAIN_REF && !TAG_PATTERN.test(ref.slice(TAG_REF_PREFIX.length))) {
      throw new Refusal(`unsupported ref ${JSON.stringify(ref)}`);
    }
    const result = spawnSync("git", ["ls-remote", this.remote, ref, `${ref}^{}`], {
      cwd: this.root,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
    });
    if (result.error || result.status !== 0) {
      throw new FactsError(
        `git ls-remote ${ref} failed: ${result.stderr.trim() || result.error?.message || "unknown error"}`,
      );
    }
    const rows = new Map<string, string>();
    for (const line of result.stdout.split(/\r?\n/)) {
      const separator = line.indexOf("\t");
      if (separator > 0) rows.set(line.slice(separator + 1), line.slice(0, separator));
    }
    const sha = rows.get(`${ref}^{}`) ?? rows.get(ref) ?? null;
    if (sha !== null && !SHA_PATTERN.test(sha))
      throw new FactsError(`git ls-remote returned an invalid SHA for ${ref}`);
    return sha;
  }

  commitOfOid(oid: string): string | null {
    requireSha(oid, "object ID");
    const result = spawnSync("git", ["rev-parse", "--verify", `${oid}^{commit}`], {
      cwd: this.root,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
    });
    if (result.error) throw new FactsError(`git rev-parse failed: ${result.error.message}`);
    if (result.status !== 0) return null;
    const sha = result.stdout.trim();
    if (!SHA_PATTERN.test(sha))
      throw new FactsError("git rev-parse returned an invalid commit SHA");
    return sha;
  }
  versionAtCommit(sha: string): string | null {
    requireSha(sha, "commit");
    const result = spawnSync("git", ["show", `${sha}:VERSION`], {
      cwd: this.root,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
    });
    if (result.error)
      throw new FactsError(`git show ${sha}:VERSION failed: ${result.error.message}`);
    if (result.status !== 0) return null;
    return result.stdout.trim();
  }
}

class GithubApi implements GithubFacts {
  private readonly repo: string;

  constructor(repo: string) {
    requireRepo(repo);
    this.repo = repo;
  }

  private get(path: string): { status: number; body: unknown } {
    const result = spawnSync("gh", ["api", "--method", "GET", path], {
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    });
    if (result.error) throw new FactsError(`gh api ${path} failed: ${result.error.message}`);
    if (result.status === 0) {
      try {
        return { status: 200, body: JSON.parse(result.stdout) as unknown };
      } catch (error) {
        throw new FactsError(`gh api ${path} returned invalid JSON: ${String(error)}`);
      }
    }
    const match = /HTTP (\d{3})/.exec(result.stderr);
    const status = match?.[1] ? Number(match[1]) : 0;
    if (status === 404) return { status, body: null };
    throw new FactsError(
      `gh api ${path} failed (status ${status || "unknown"}): ${result.stderr.trim()}`,
    );
  }

  private object(body: unknown, label: string): Record<string, unknown> {
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      throw new FactsError(`${label} is not a JSON object`);
    }
    return body as Record<string, unknown>;
  }

  greenMainPush(sha: string): boolean {
    requireSha(sha, "candidate commit");
    const result = this.get(
      `repos/${this.repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&per_page=100`,
    );
    if (result.status === 404) return false;
    const runs = this.object(result.body, "ci.yml runs").workflow_runs;
    if (!Array.isArray(runs))
      throw new FactsError("ci.yml runs response has no workflow_runs array");
    return runs.some((run: unknown) => {
      if (run === null || typeof run !== "object" || Array.isArray(run)) return false;
      const row = run as Record<string, unknown>;
      return (
        row.head_sha === sha &&
        row.event === "push" &&
        row.head_branch === "main" &&
        row.conclusion === "success"
      );
    });
  }

  release(tag: string): ReleaseInfo | null {
    requireTag(tag);
    const result = this.get(`repos/${this.repo}/releases/tags/${tag}`);
    if (result.status === 404) return null;
    const release = this.object(result.body, `release ${tag}`);
    if (release.tag_name !== tag) {
      throw new FactsError(`release ${tag} response names tag ${JSON.stringify(release.tag_name)}`);
    }
    if (
      typeof release.draft !== "boolean" ||
      typeof release.prerelease !== "boolean" ||
      typeof release.immutable !== "boolean"
    ) {
      throw new FactsError(`release ${tag} has malformed publication state`);
    }
    if (!Array.isArray(release.assets)) throw new FactsError(`release ${tag} has no assets array`);
    const assets: string[] = [];
    for (const entry of release.assets) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        throw new FactsError(`release ${tag} has a malformed asset entry`);
      }
      const name = (entry as Record<string, unknown>).name;
      if (typeof name !== "string")
        throw new FactsError(`release ${tag} has an asset without a name`);
      assets.push(name);
    }
    const assetSet = new Set(assets);
    if (assetSet.size !== assets.length)
      throw new FactsError(`release ${tag} has duplicate asset names`);
    return {
      draft: release.draft,
      prerelease: release.prerelease,
      immutable: release.immutable,
      assets: assetSet,
    };
  }

  statuses(ref: string): StatusFact[] {
    const result = this.get(`repos/${this.repo}/commits/${ref}/statuses?per_page=100`);
    if (result.status === 404) return [];
    if (!Array.isArray(result.body))
      throw new FactsError(`commit statuses for ${ref} are not a JSON array`);
    return result.body.map((entry: unknown): StatusFact => {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        throw new FactsError(`commit statuses for ${ref} contain a malformed entry`);
      }
      const row = entry as Record<string, unknown>;
      const creator = row.creator;
      const login =
        creator !== null && typeof creator === "object" && !Array.isArray(creator)
          ? (creator as Record<string, unknown>).login
          : undefined;
      if (typeof row.context !== "string" || typeof row.state !== "string") {
        throw new FactsError(`commit statuses for ${ref} contain an entry without context/state`);
      }
      if (login !== undefined && typeof login !== "string") {
        throw new FactsError(`commit status ${row.context} has a malformed creator`);
      }
      return {
        context: row.context,
        state: row.state,
        creator: typeof login === "string" ? { login } : null,
        targetUrl: typeof row.target_url === "string" ? row.target_url : null,
      };
    });
  }

  run(id: string): WorkflowRunFact {
    if (!/^\d+$/.test(id)) throw new Refusal(`workflow run ID ${JSON.stringify(id)} is invalid`);
    const result = this.get(`repos/${this.repo}/actions/runs/${id}`);
    if (result.status === 404) throw new FactsError(`workflow run ${id} does not exist`);
    const run = this.object(result.body, `workflow run ${id}`);
    return {
      conclusion: typeof run.conclusion === "string" ? run.conclusion : null,
      event: typeof run.event === "string" ? run.event : null,
      path: typeof run.path === "string" ? run.path : null,
      headSha: typeof run.head_sha === "string" ? run.head_sha : null,
      headBranch: typeof run.head_branch === "string" ? run.head_branch : null,
    };
  }
}

function pickCommand(argv: readonly (string | undefined)[]): {
  command: string;
  rest: readonly (string | undefined)[];
} {
  const [command, ...rest] = argv;
  if (command === undefined || command.startsWith("--")) throw new Refusal("a command is required");
  return { command, rest };
}

function nextOption(pending: readonly (string | undefined)[]): {
  key: string;
  value: string;
  tail: readonly (string | undefined)[];
} {
  const [key, value, ...tail] = pending;
  if (key === undefined || !key.startsWith("--") || value === undefined || value.startsWith("--")) {
    throw new Refusal("options must be --name value pairs");
  }
  return { key, value, tail };
}

function parseFlags(argv: readonly string[]): { command: string; options: Map<string, string> } {
  const { command, rest } = pickCommand(argv);
  const options = new Map<string, string>();
  let pending = rest;
  while (pending.length > 0) {
    const { key, value, tail } = nextOption(pending);
    if (options.has(key)) throw new Refusal(`option ${key} was repeated`);
    options.set(key, value);
    pending = tail;
  }
  return { command, options };
}

function option(options: Map<string, string>, name: string, required = false): string {
  const value = options.get(name);
  if (value === undefined && required) throw new Refusal(`missing ${name}`);
  return value ?? "";
}

function rejectUnknownOptions(options: Map<string, string>, allowed: readonly string[]): void {
  const allowedSet = new Set(allowed);
  const unknown = [...options.keys()].find((key) => !allowedSet.has(key));
  if (unknown !== undefined) throw new Refusal(`unknown option ${unknown}`);
}

function cli(argv: readonly string[]): number {
  try {
    const { command, options } = parseFlags(argv);
    const common = ["--repo", "--remote", "--root"];
    const repo = option(options, "--repo", true);
    const refs = new GitRefs(
      option(options, "--remote") || "origin",
      option(options, "--root") || ".",
    );
    const api = new GithubApi(repo);
    if (command === "resolve") {
      rejectUnknownOptions(options, [
        ...common,
        "--event",
        "--event-ref",
        "--event-sha",
        "--tag",
        "--candidate-sha",
      ]);
      const identity = resolveRelease(
        {
          repo,
          event: option(options, "--event", true),
          eventRef: option(options, "--event-ref", true),
          eventSha: option(options, "--event-sha", true),
          tag: option(options, "--tag"),
          candidateSha: option(options, "--candidate-sha"),
        },
        refs,
        api,
      );
      console.log(
        JSON.stringify({
          mode: identity.mode,
          release_sha: identity.releaseSha,
          release_tag: identity.releaseTag,
        }),
      );
      return 0;
    }
    if (command === "require-main") {
      rejectUnknownOptions(options, [...common, "--sha"]);
      requireMain(option(options, "--sha", true), refs, api);
      return 0;
    }
    if (command === "receipt") {
      rejectUnknownOptions(options, [...common, "--tag"]);
      const settled = receipt(repo, option(options, "--tag", true), refs, api);
      if (settled !== null) console.log(settled);
      return 0;
    }
    if (command === "candidate-receipt") {
      rejectUnknownOptions(options, [...common, "--sha", "--tag"]);
      console.log(
        candidateReceipt(repo, option(options, "--sha", true), option(options, "--tag", true), api)
          ? "true"
          : "false",
      );
      return 0;
    }
    if (command === "verify-published") {
      rejectUnknownOptions(options, [...common, "--tag"]);
      console.log(verifyPublishedRelease(repo, option(options, "--tag", true), refs, api));
      return 0;
    }
    if (command === "existing-release") {
      rejectUnknownOptions(options, [...common, "--tag"]);
      console.log(validateExistingRelease(api, option(options, "--tag", true)));
      return 0;
    }
    throw new Refusal(`unknown command ${JSON.stringify(command)}`);
  } catch (error) {
    const code = error instanceof FactsError ? 2 : 1;
    console.error(`release-identity: ${error instanceof Error ? error.message : String(error)}`);
    return code;
  }
}

const entry = process.argv.at(1);
if (
  entry !== undefined &&
  ["release-identity.ts", "release-identity.js"].includes(basename(entry))
) {
  process.exitCode = cli(process.argv.slice(2));
}
