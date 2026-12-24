/**
 * Sandbox launch policy for the isolated plugin host (plan 125, R-04).
 *
 * The child is launched with Node's permission model and nothing else:
 * `--permission` denies filesystem writes, child processes, worker threads,
 * addons, code generation from strings, and (on Node >= 26) network sockets by
 * default. Read access is narrowed to the roots passed in `extraFsRead` plus
 * the plugin directory; the environment is built from scratch so no variable
 * of the parent — least of all a credential — is inherited.
 *
 * The measured matrix behind these defaults lives in `plans/125` (ISO-02) and
 * `docs/decisions/0017-plugin-process-isolation.md`.
 */
import { dirname } from "node:path";
import { parseManifest, type PluginManifest } from "@do-sift/kernel";

export interface IsolationLimits {
  /** Wall-clock budget for one host→child request; the child is killed on expiry. */
  wallClockMs: number;
  /** Budget for the child's own start-up and version handshake (module import + factory). */
  handshakeMs: number;
  /** Passed as `--max-old-space-size`; the heap refuses growth past it. */
  maxHeapMb: number;
  /** Bytes of child stdout/stderr output that is not a protocol frame. */
  maxOutputBytes: number;
  /** Largest single protocol frame accepted in either direction. */
  maxFrameBytes: number;
  /** Child restarts allowed inside one activation before the host refuses. */
  maxRestarts: number;
  /** Grace period after `deactivate` before the child is killed outright. */
  shutdownGraceMs: number;
}

/**
 * Defaults are evidence-based (ISO-02 latency on Node 26.15.0 win32: cold
 * start median 90 ms, round trip median 1.78 ms, p95 2 ms): a 5 s wall clock is
 * >50x a cold start, the heap cap matches the gate's 128 MiB budget, and the
 * output/frame cap is 1 MiB.
 */
export const DEFAULT_LIMITS: IsolationLimits = {
  wallClockMs: 5_000,
  handshakeMs: 5_000,
  maxHeapMb: 128,
  maxOutputBytes: 1_048_576,
  maxFrameBytes: 1_048_576,
  maxRestarts: 2,
  shutdownGraceMs: 1_000,
};

const MINIMUM_LIMITS: IsolationLimits = {
  wallClockMs: 1,
  handshakeMs: 50,
  maxHeapMb: 16,
  maxOutputBytes: 1,
  maxFrameBytes: 1,
  maxRestarts: 0,
  shutdownGraceMs: 1,
};

function checkedLimit(
  name: string,
  value: number | undefined,
  fallback: number,
  minimum: number,
): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new Error(
      `isolation limit ${name} must be an integer >= ${minimum} (got ${String(value)})`,
    );
  }
  return value;
}

/** Merge overrides onto the defaults, refusing anything unsafe. */
export function resolveLimits(overrides: Partial<IsolationLimits> = {}): IsolationLimits {
  return {
    wallClockMs: checkedLimit(
      "wallClockMs",
      overrides.wallClockMs,
      DEFAULT_LIMITS.wallClockMs,
      MINIMUM_LIMITS.wallClockMs,
    ),
    handshakeMs: checkedLimit(
      "handshakeMs",
      overrides.handshakeMs,
      DEFAULT_LIMITS.handshakeMs,
      MINIMUM_LIMITS.handshakeMs,
    ),
    maxHeapMb: checkedLimit(
      "maxHeapMb",
      overrides.maxHeapMb,
      DEFAULT_LIMITS.maxHeapMb,
      MINIMUM_LIMITS.maxHeapMb,
    ),
    maxOutputBytes: checkedLimit(
      "maxOutputBytes",
      overrides.maxOutputBytes,
      DEFAULT_LIMITS.maxOutputBytes,
      MINIMUM_LIMITS.maxOutputBytes,
    ),
    maxFrameBytes: checkedLimit(
      "maxFrameBytes",
      overrides.maxFrameBytes,
      DEFAULT_LIMITS.maxFrameBytes,
      MINIMUM_LIMITS.maxFrameBytes,
    ),
    maxRestarts: checkedLimit(
      "maxRestarts",
      overrides.maxRestarts,
      DEFAULT_LIMITS.maxRestarts,
      MINIMUM_LIMITS.maxRestarts,
    ),
    shutdownGraceMs: checkedLimit(
      "shutdownGraceMs",
      overrides.shutdownGraceMs,
      DEFAULT_LIMITS.shutdownGraceMs,
      MINIMUM_LIMITS.shutdownGraceMs,
    ),
  };
}

export interface BuildChildLaunchInput {
  nodePath: string;
  /** Path of the child host entry (`child-main.ts` in source, `.js` in dist). */
  entryModule: string;
  /** Directory holding the plugin module (or bundle) the child may read. */
  pluginDir: string;
  manifest: PluginManifest;
  platform: NodeJS.Platform;
  limits?: Partial<IsolationLimits> | undefined;
  /** Extra read-only roots: the isolation package itself and `zod`. */
  extraFsRead?: readonly string[] | undefined;
  cwd?: string | undefined;
}

export interface ChildLaunch {
  command: string;
  args: string[];
  /** A freshly built environment: never spread from `process.env`. */
  env: Record<string, string>;
  cwd: string;
  fsReadRoots: string[];
}

const SUPPORTED_PLATFORMS: readonly NodeJS.Platform[] = ["linux", "darwin", "win32"];

/**
 * Build the child command line and environment. The manifest is validated
 * here (and again at registration) so a launch can never be built for a
 * malformed plugin record.
 */
export function buildChildLaunch(input: BuildChildLaunchInput): ChildLaunch {
  parseManifest(input.manifest);
  const limits = resolveLimits(input.limits ?? {});
  if (!SUPPORTED_PLATFORMS.includes(input.platform)) {
    throw new Error(`unsupported platform for plugin isolation: ${input.platform}`);
  }
  if (input.entryModule.trim().length === 0) {
    throw new Error("entryModule is required to launch an isolated plugin child");
  }
  if (input.pluginDir.trim().length === 0) {
    throw new Error("pluginDir is required to launch an isolated plugin child");
  }

  const roots: string[] = [];
  function addRoot(root: string): void {
    const trimmed = root.trim();
    if (trimmed.length === 0) return;
    if (!roots.includes(trimmed)) roots.push(trimmed);
  }
  addRoot(input.pluginDir);
  addRoot(dirname(input.entryModule));
  for (const extra of input.extraFsRead ?? []) addRoot(extra);

  const args = [
    "--permission",
    "--disallow-code-generation-from-strings",
    ...roots.map((root) => `--allow-fs-read=${root}`),
    `--max-old-space-size=${limits.maxHeapMb}`,
    input.entryModule,
  ];

  return {
    command: input.nodePath,
    args,
    // Intentionally empty: the OS populates its own few variables, the parent's
    // environment (and any planted secret) never crosses the boundary.
    env: {},
    cwd: input.cwd ?? input.pluginDir,
    fsReadRoots: roots,
  };
}

/** Node major version that ships the network permission (`--allow-net`). */
export const ISOLATION_MIN_NODE_MAJOR = 26;

export interface IsolationSupportMatrix {
  platform: NodeJS.Platform;
  nodeMajor: number;
  fs: "denied";
  childProcess: "denied";
  worker: "denied";
  addons: "denied";
  codeGeneration: "denied";
  environment: "scrubbed";
  /**
   * `"denied"` when the runtime has a network permission and none is granted
   * (Node >= 26). `"gap"` on older runtimes, where sockets stay reachable:
   * a named platform gap, never a silent omission (ADR 0017).
   */
  network: "denied" | "gap";
  /** True only when every row is contained, i.e. no named gap remains. */
  untrusted: boolean;
}

/**
 * The containment matrix as measured in ISO-02 (Node 26.15.0 win32) and
 * re-measured by the hostile suite on each CI platform. Only the Node version
 * changes a row: the network permission arrived in Node 26.
 */
export function isolationSupport(
  platform: NodeJS.Platform = process.platform,
  nodeVersion: string = process.versions.node,
): IsolationSupportMatrix {
  const parsed = Number.parseInt(nodeVersion.split(".")[0] ?? "", 10);
  const nodeMajor = Number.isSafeInteger(parsed) ? parsed : 0;
  const network = nodeMajor >= ISOLATION_MIN_NODE_MAJOR ? "denied" : "gap";
  return {
    platform,
    nodeMajor,
    fs: "denied",
    childProcess: "denied",
    worker: "denied",
    addons: "denied",
    codeGeneration: "denied",
    environment: "scrubbed",
    network,
    untrusted: network === "denied",
  };
}
