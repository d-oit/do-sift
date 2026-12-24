/**
 * Isolated plugin supervisor (plan 125, R-04; ADR 0017).
 *
 * `IsolatedPluginHost` runs one plugin inside its own Node child process and
 * talks to it over the versioned stdio protocol: requests on the child's
 * stdin (fd 0), frames from the child on fd 3, human output on stdout/stderr.
 * The child is launched by `sandbox.ts` (permission model, scrubbed env, heap
 * cap); this file adds the supervisor on top — version handshake in both
 * directions, per-request wall clock mapped from `AbortSignal`, output-byte
 * and frame caps, crash containment, bounded restart, and a graceful
 * `deactivate` that always ends in a dead process.
 *
 * Capabilities are brokered here, in the parent: the child asks, the parent
 * answers from the manifest's allowlists, the guardrails policy and the
 * host-provided secret resolver. The child never holds a resolver reference.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import {
  SHIPPED_GUARDRAILS,
  assertGuardrailsIntegrity,
  evaluateGuardrails,
  type GuardrailCapability,
  type GuardrailDecision,
  type GuardrailRequest,
  type GuardrailsPolicy,
} from "@do-sift/contracts";
import { parseManifest, type PluginInstance, type PluginManifest } from "@do-sift/kernel";
import { bundleChildWithPlugin } from "./bundle.js";
import { IsolationError, toIsolationError } from "./errors.js";
import {
  BrokerMethod,
  bootstrapFrame,
  defaultInvokeAllowlist,
  encodeFrame,
  errorResponse,
  okResponse,
  parseFrameLine,
  ProtocolError,
  requestFrame,
  type Frame,
  type HelloFrame,
  type IsoErrorPayload,
  type RequestFrame,
  type ResponseFrame,
} from "./protocol.js";
import { buildChildLaunch, resolveLimits, type IsolationLimits } from "./sandbox.js";

export interface IsolatedLogger {
  info(message: string): void;
  warn(message: string): void;
}

export interface IsolatedEvents {
  emit(type: string, payload: Readonly<Record<string, unknown>>): void;
}

export interface IsolatedPluginHostOptions {
  /** Node binary for the child; defaults to the running runtime. */
  nodePath?: string;
  platform?: NodeJS.Platform;
  limits?: Partial<IsolationLimits>;
  logger?: IsolatedLogger;
  events?: IsolatedEvents;
  /** Parent-side secret resolver; the child only ever names a secret. */
  secretResolver?: (name: string) => Promise<string | undefined>;
  /** Guardrails document; validated like the kernel does (extension-only). */
  guardrailsPolicy?: unknown;
  /** Directory the child/plugin bundles are written to; defaults to os.tmpdir(). */
  scratchRoot?: string;
}

export interface IsolatedActivationOptions {
  /** Module exporting the factory named by `manifest.entry` (`.ts` is bundled first). */
  modulePath: string;
  /** Overrides the per-kind default invoke allowlist. */
  invokeAllowlist?: readonly string[];
}

export interface InvokeOptions {
  /** Aborts the request; the child keeps running unless the wall clock expires. */
  signal?: AbortSignal;
  /** Overrides `limits.wallClockMs` for this call. */
  timeoutMs?: number;
}

interface Pending {
  readonly method: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: IsolationError) => void;
  readonly timer: NodeJS.Timeout;
  readonly onAbort: (() => void) | undefined;
  readonly signal: AbortSignal | undefined;
}

interface PendingHello {
  readonly resolve: (frame: HelloFrame) => void;
  readonly reject: (error: IsolationError) => void;
  readonly timer: NodeJS.Timeout;
}

type ChildState = "starting" | "live" | "crashed" | "stopped";

const FRAME_FD = 3;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function brokerPayload(error: unknown): IsoErrorPayload {
  const iso = toIsolationError(error, "plugin");
  return { kind: iso.kind, message: iso.message.slice(0, 2000) };
}

/**
 * One activated plugin living in its own child process. Satisfies
 * `PluginInstance` so a kernel-compatible caller can hold it, and adds
 * `invoke` for the allowlisted instance methods.
 */
export class IsolatedPluginInstance implements PluginInstance {
  readonly manifest: PluginManifest;
  private state: ChildState = "starting";
  private child: ChildProcess | undefined;
  private pid: number | undefined;
  private restarts = 0;
  private nextId = 1;
  private frameBuffer = "";
  private outputBytes = 0;
  private exitError: IsolationError | undefined;
  private exitPromise: Promise<void> | undefined;
  private exitResolvers: Array<() => void> = [];
  private pending = new Map<number, Pending>();
  private pendingHello: PendingHello | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly limits: IsolationLimits;
  private readonly hostsAllowed: ReadonlySet<string>;
  private readonly secretsAllowed: ReadonlySet<string>;
  private readonly invokeAllowlist: readonly string[];

  constructor(
    private readonly host: IsolatedPluginHost,
    manifest: PluginManifest,
    private readonly launchPaths: { childEntry: string; pluginEntry: string; pluginDir: string },
    private readonly scratchDir: string,
    activation: IsolatedActivationOptions,
  ) {
    this.manifest = manifest;
    this.limits = host.limits;
    this.hostsAllowed = new Set(manifest.permissions.networkHosts);
    this.secretsAllowed = new Set(manifest.permissions.secrets);
    const requested = activation.invokeAllowlist;
    this.invokeAllowlist =
      requested === undefined ? defaultInvokeAllowlist(manifest.kind) : [...requested];
  }

  /** Process id of the current child, when one is running. */
  get currentPid(): number | undefined {
    return this.pid;
  }

  /** Restarts spent inside this activation (budget: `limits.maxRestarts`). */
  get restartCount(): number {
    return this.restarts;
  }

  get lifecycle(): ChildState {
    return this.state;
  }

  /** Mirrors `Kernel.activate`: spawn the child, handshake, activate the plugin. */
  async activate(): Promise<void> {
    await this.serialize(async () => {
      if (this.state === "live") return;
      if (this.state === "stopped") {
        throw new IsolationError("plugin", "isolated plugin was deactivated");
      }
      await this.startChild();
      this.state = "live";
    });
  }

  /** Allowlisted plugin instance method, executed inside the child process. */
  async invoke<T = unknown>(
    method: string,
    args: readonly unknown[] = [],
    options: InvokeOptions = {},
  ): Promise<T> {
    return this.serialize(async () => {
      await this.ensureLive();
      const result = await this.send("invoke", { method, args: [...args] }, options);
      return result as T;
    });
  }

  /** Graceful deactivate, then guaranteed termination and scratch cleanup. */
  async deactivate(): Promise<void> {
    await this.serialize(async () => {
      if (this.state === "stopped") return;
      const child = this.child;
      this.state = "stopped";
      if (child !== undefined) {
        try {
          await this.send("deactivate", {}, { timeoutMs: this.limits.shutdownGraceMs });
        } catch {
          // A child that cannot answer is killed below; deactivate never hangs.
        }
        if (!(await this.waitForExit(this.limits.shutdownGraceMs))) {
          this.killCurrent(
            child,
            new IsolationError("crashed", "plugin child did not exit on deactivate"),
          );
          await this.waitForExit(this.limits.shutdownGraceMs);
        }
      }
      this.rejectAll(new IsolationError("plugin", "isolated plugin was deactivated"));
    });
    await this.dispose();
  }

  /** Remove scratch directories; safe to call twice. */
  async dispose(): Promise<void> {
    await rm(this.scratchDir, { recursive: true, force: true }).catch(() => undefined);
  }

  // ---- supervisor internals -------------------------------------------------

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async ensureLive(): Promise<void> {
    if (this.state === "live") return;
    if (this.state === "stopped" || this.state === "starting") {
      throw new IsolationError("plugin", "isolated plugin is not active");
    }
    if (this.restarts >= this.limits.maxRestarts) {
      throw new IsolationError(
        "crashed",
        `plugin child crashed and the restart budget (${this.limits.maxRestarts}) is exhausted`,
      );
    }
    this.restarts += 1;
    await this.startChild();
    this.state = "live";
  }

  private async startChild(): Promise<void> {
    this.state = "starting";
    const launch = buildChildLaunch({
      nodePath: this.host.nodePath,
      entryModule: this.launchPaths.childEntry,
      pluginDir: this.launchPaths.pluginDir,
      manifest: this.manifest,
      platform: this.host.platform,
      limits: this.limits,
      cwd: this.scratchDir,
    });
    const child = spawn(launch.command, launch.args, {
      cwd: launch.cwd,
      env: launch.env,
      stdio: ["pipe", "pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    this.pid = child.pid;
    this.frameBuffer = "";
    this.outputBytes = 0;
    this.exitError = undefined;
    this.exitPromise = new Promise<void>((resolve) => {
      this.exitResolvers.push(resolve);
    });

    const frames = child.stdio.at(FRAME_FD) as Readable | null | undefined;
    if (frames !== null && frames !== undefined) {
      frames.on("data", (chunk: Buffer) => {
        this.onFrameBytes(chunk);
      });
    }
    const stdout = child.stdout;
    if (stdout !== null) {
      stdout.on("data", (chunk: Buffer) => {
        this.countOutput(chunk.length);
      });
    }
    const stderr = child.stderr;
    if (stderr !== null) {
      stderr.on("data", (chunk: Buffer) => {
        this.countOutput(chunk.length);
      });
    }
    const stdin = child.stdin;
    if (stdin !== null) {
      // EPIPE after a child death is expected; the exit handler reports the cause.
      stdin.on("error", (error: Error) => {
        this.onChildGone(
          child,
          new IsolationError("crashed", `plugin child stdin failed: ${error.message}`),
        );
      });
    }
    child.on("error", (error) => {
      this.onChildGone(
        child,
        new IsolationError("crashed", `plugin child failed: ${error.message}`),
      );
    });
    child.on("exit", (code, signal) => {
      const detail = `plugin child exited (${code === null ? `signal ${signal ?? "unknown"}` : `code ${code}`})`;
      this.onChildGone(child, new IsolationError("crashed", detail));
    });

    if (child.pid === undefined) {
      this.onChildGone(child, new IsolationError("crashed", "plugin child did not start"));
      throw new IsolationError("crashed", "plugin child did not start");
    }

    const helloPromise = this.waitForHello(child);
    this.writeFrame(
      bootstrapFrame(
        this.manifest,
        this.launchPaths.pluginEntry,
        this.invokeAllowlist,
        this.host.guardrailsPolicy,
      ),
    );
    try {
      const hello = await helloPromise;
      if (!hello.ok) {
        throw new IsolationError(
          hello.error.kind,
          `plugin child refused the handshake: ${hello.error.message}`,
        );
      }
      await this.send("activate", {}, {});
    } catch (error) {
      // A child that never finished starting must not outlive the failed attempt.
      this.killCurrent(child, toIsolationError(error, "crashed"));
      throw error;
    }
  }

  private waitForHello(child: ChildProcess): Promise<HelloFrame> {
    return new Promise<HelloFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingHello = undefined;
        const error = new IsolationError(
          "timeout",
          "plugin child did not complete the handshake in time",
        );
        reject(error);
        this.killCurrent(child, error);
      }, this.limits.handshakeMs);
      this.pendingHello = { resolve, reject, timer };
    });
  }

  private send(
    method: "activate" | "deactivate" | "invoke",
    params: Record<string, unknown>,
    options: InvokeOptions,
  ): Promise<unknown> {
    const child = this.child;
    if (child === undefined) {
      return Promise.reject(new IsolationError("crashed", "plugin child is not running"));
    }
    const stdin = child.stdin;
    if (stdin === null) {
      return Promise.reject(new IsolationError("crashed", "plugin child is not running"));
    }
    const timeoutMs = options.timeoutMs ?? this.limits.wallClockMs;
    const id = this.nextId;
    this.nextId += 1;
    let line: string;
    try {
      line = encodeFrame(requestFrame(id, method, params));
    } catch (error) {
      return Promise.reject(toIsolationError(error, "limit"));
    }
    return new Promise<unknown>((resolve, reject) => {
      const signal = options.signal;
      if (signal !== undefined && signal.aborted) {
        reject(new IsolationError("timeout", `request "${method}" was aborted by the caller`));
        return;
      }
      const timer = setTimeout(() => {
        this.onRequestExpire(id, method, timeoutMs, child);
      }, timeoutMs);
      const onAbort =
        signal === undefined
          ? undefined
          : (): void => {
              this.rejectPending(
                id,
                new IsolationError("timeout", `request "${method}" was aborted by the caller`),
              );
            };
      if (signal !== undefined && onAbort !== undefined) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      this.pending.set(id, { method, resolve, reject, timer, onAbort, signal });
      stdin.write(line);
    });
  }

  private onRequestExpire(
    id: number,
    method: string,
    timeoutMs: number,
    child: ChildProcess,
  ): void {
    const error = new IsolationError(
      "timeout",
      `plugin did not answer "${method}" within ${timeoutMs} ms`,
    );
    this.rejectPending(id, error);
    this.killCurrent(child, error);
  }

  /** Remove a pending request, stop its wall clock and abort listener, then reject it. */
  private rejectPending(id: number, error: IsolationError): void {
    const entry = this.pending.get(id);
    if (entry === undefined) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    if (entry.signal !== undefined && entry.onAbort !== undefined) {
      entry.signal.removeEventListener("abort", entry.onAbort);
    }
    entry.reject(error);
  }

  private writeFrame(frame: Frame): void {
    const child = this.child;
    if (child === undefined || child.stdin === null) return;
    try {
      child.stdin.write(encodeFrame(frame));
    } catch {
      // The child is gone or the frame is oversize; its exit handler reports it.
    }
  }

  private onFrameBytes(chunk: Buffer): void {
    this.frameBuffer += chunk.toString("utf8");
    for (;;) {
      const newline = this.frameBuffer.indexOf("\n");
      if (newline === -1) break;
      const line = this.frameBuffer.slice(0, newline);
      this.frameBuffer = this.frameBuffer.slice(newline + 1);
      this.handleLine(line);
    }
    if (Buffer.byteLength(this.frameBuffer, "utf8") > this.limits.maxFrameBytes) {
      this.frameBuffer = "";
      this.killCurrent(
        this.child,
        new IsolationError("limit", `child frame exceeded ${this.limits.maxFrameBytes} bytes`),
      );
    }
  }

  private handleLine(line: string): void {
    if (line.trim().length === 0) return;
    let frame: Frame;
    try {
      frame = parseFrameLine(line, this.limits.maxFrameBytes);
    } catch (error) {
      if (error instanceof ProtocolError && error.reason === "too-large") {
        this.killCurrent(
          this.child,
          new IsolationError("limit", `child frame exceeded ${this.limits.maxFrameBytes} bytes`),
        );
      }
      // Malformed or forged frames are dropped: the child cannot steer the parent with them.
      return;
    }
    if (frame.kind === "response") {
      this.settle(frame);
      return;
    }
    if (frame.kind === "hello") {
      this.settleHello(frame);
      return;
    }
    if (frame.kind === "request") {
      void this.serveBroker(frame);
    }
  }

  private settle(frame: ResponseFrame): void {
    const entry = this.pending.get(frame.id);
    if (entry === undefined) return; // unsolicited or duplicate response: dropped
    // Settle here, not in the timer: a refused request must not leave its wall
    // clock running, or expiry would kill a healthy child afterwards.
    this.pending.delete(frame.id);
    clearTimeout(entry.timer);
    if (entry.signal !== undefined && entry.onAbort !== undefined) {
      entry.signal.removeEventListener("abort", entry.onAbort);
    }
    if (frame.ok) {
      entry.resolve(frame.result);
      return;
    }
    entry.reject(new IsolationError(frame.error.kind, frame.error.message));
  }

  private settleHello(frame: HelloFrame): void {
    const waiter = this.pendingHello;
    if (waiter === undefined) return;
    this.pendingHello = undefined;
    clearTimeout(waiter.timer);
    waiter.resolve(frame);
  }

  private async serveBroker(request: RequestFrame): Promise<void> {
    const parsed = BrokerMethod.safeParse(request.method);
    if (!parsed.success) {
      this.writeFrame(
        errorResponse(request.id, {
          kind: "protocol",
          message: `method is not a broker capability: ${request.method}`,
        }),
      );
      return;
    }
    try {
      const result = await this.resolveBroker(parsed.data, request.params);
      this.writeFrame(okResponse(request.id, result === undefined ? null : result));
    } catch (error) {
      const payload = brokerPayload(error);
      this.writeFrame(errorResponse(request.id, payload));
    }
  }

  private async resolveBroker(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "logger.info":
        this.host.logger.info(String(params.message ?? ""));
        return null;
      case "logger.warn":
        this.host.logger.warn(String(params.message ?? ""));
        return null;
      case "events.emit":
        this.host.events.emit(
          String(params.type ?? ""),
          isRecord(params.payload) ? params.payload : {},
        );
        return null;
      case "network.assertHostAllowed": {
        const host = String(params.host ?? "");
        if (!this.hostsAllowed.has(host)) {
          throw new IsolationError(
            "capability",
            `plugin ${this.manifest.name} is not allowed to contact host "${host}"`,
          );
        }
        return null;
      }
      case "secrets.assertNameAllowed": {
        const name = String(params.name ?? "");
        this.assertSecretAllowed(name);
        return null;
      }
      case "secrets.resolve": {
        const name = String(params.name ?? "");
        this.assertSecretAllowed(name);
        const resolver = this.host.secretResolver;
        if (resolver === undefined) {
          throw new IsolationError("capability", `no secret resolver is configured for "${name}"`);
        }
        const value = await resolver(name);
        if (value === undefined) {
          throw new IsolationError("capability", `secret "${name}" is not available`);
        }
        return value;
      }
      case "guardrails.check": {
        const request = isRecord(params.request) ? (params.request as GuardrailRequest) : {};
        return this.checkGuardrails(request);
      }
      case "guardrails.assertAllowed": {
        const request = isRecord(params.request) ? (params.request as GuardrailRequest) : {};
        const decision = this.checkGuardrails(request);
        if (decision.decision !== "allow") {
          throw new IsolationError("guardrail", decision.reason);
        }
        return null;
      }
      default:
        throw new IsolationError("protocol", `unknown broker method: ${method}`);
    }
  }

  private assertSecretAllowed(name: string): void {
    if (!this.secretsAllowed.has(name)) {
      throw new IsolationError(
        "capability",
        `plugin ${this.manifest.name} is not allowed to resolve secret "${name}"`,
      );
    }
  }

  /** Same judgement the kernel applies in-process (ADR 0005 / INV-003). */
  private checkGuardrails(request: GuardrailRequest): GuardrailDecision {
    const declared: GuardrailCapability[] = this.manifest.capabilities.filter(
      (capability): capability is GuardrailCapability =>
        capability === "browser" || capability === "computer",
    );
    const merged: GuardrailRequest = { granted: true };
    const capability = request.capability;
    if (capability === undefined) {
      const only = declared.length === 1 ? declared[0] : undefined;
      if (only !== undefined) merged.capability = only;
    } else if (!declared.includes(capability)) {
      return {
        decision: "deny",
        rule: "unknown-capability",
        reason: `guardrails: plugin declares no "${capability}" capability`,
      };
    } else {
      merged.capability = capability;
    }
    if (request.action !== undefined) merged.action = request.action;
    if (request.host !== undefined) merged.host = request.host;
    if (request.consent !== undefined) merged.consent = request.consent;
    return evaluateGuardrails(this.host.guardrailsPolicyDocument, merged);
  }

  private countOutput(bytes: number): void {
    this.outputBytes += bytes;
    if (this.outputBytes > this.limits.maxOutputBytes) {
      this.killCurrent(
        this.child,
        new IsolationError(
          "limit",
          `child output exceeded ${this.limits.maxOutputBytes} bytes (plugin output is not a channel)`,
        ),
      );
    }
  }

  /** Terminate the child and attribute its exit to `reason`. */
  private killCurrent(child: ChildProcess | undefined, reason: IsolationError): void {
    if (child === undefined || this.child !== child) return;
    this.exitError = reason;
    // The lifecycle flips here, not on the async exit event, so a caller that
    // sees the rejected request already sees the child as crashed.
    if (this.state === "live" || this.state === "starting") this.state = "crashed";
    // Pending requests cannot be answered by a killed child: refuse them now,
    // before a late frame already on the wire could resolve one.
    this.rejectAll(reason);
    try {
      child.kill("SIGKILL");
    } catch {
      // Already gone; the exit handler still runs.
    }
  }

  private onChildGone(child: ChildProcess, error: IsolationError): void {
    if (this.child !== child) return; // stale event from a replaced child
    const reason = this.exitError ?? error;
    this.child = undefined;
    this.pid = undefined;
    this.exitError = undefined;
    const resolvers = this.exitResolvers.splice(0);
    for (const resolve of resolvers) resolve();
    if (this.state !== "stopped" && this.state !== "starting") this.state = "crashed";
    this.rejectAll(reason);
  }

  private rejectAll(error: IsolationError): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const entry of pending) {
      clearTimeout(entry.timer);
      if (entry.signal !== undefined && entry.onAbort !== undefined) {
        entry.signal.removeEventListener("abort", entry.onAbort);
      }
      entry.reject(error);
    }
    const hello = this.pendingHello;
    if (hello !== undefined) {
      this.pendingHello = undefined;
      clearTimeout(hello.timer);
      hello.reject(error);
    }
  }

  private async waitForExit(timeoutMs: number): Promise<boolean> {
    const exit = this.exitPromise;
    if (exit === undefined) return true;
    if (this.child === undefined) return true;
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
      }, timeoutMs);
    });
    const outcome = await Promise.race([exit.then(() => true), expired]);
    if (timer !== undefined) clearTimeout(timer);
    return outcome;
  }
}

/**
 * The parent-side host: validates the manifest, bundles the child entry and the
 * plugin module into one file per activation, and hands out isolated instances.
 */
export class IsolatedPluginHost {
  readonly limits: IsolationLimits;
  readonly platform: NodeJS.Platform;
  readonly nodePath: string;
  readonly logger: IsolatedLogger;
  readonly events: IsolatedEvents;
  readonly secretResolver: ((name: string) => Promise<string | undefined>) | undefined;
  readonly guardrailsPolicyDocument: GuardrailsPolicy;
  /** JSON-safe mirror of the validated document, shipped to the child once. */
  readonly guardrailsPolicy: Record<string, unknown>;
  private readonly scratchRoot: string;
  private readonly instances = new Set<IsolatedPluginInstance>();

  constructor(options: IsolatedPluginHostOptions = {}) {
    this.limits = resolveLimits(options.limits ?? {});
    this.platform = options.platform ?? process.platform;
    this.nodePath = options.nodePath ?? process.execPath;
    this.logger = options.logger ?? {
      info: (message): void => {
        console.info(`[isolated] ${message}`);
      },
      warn: (message): void => {
        console.warn(`[isolated] ${message}`);
      },
    };
    this.events = options.events ?? { emit: () => undefined };
    this.secretResolver = options.secretResolver;
    this.guardrailsPolicyDocument = assertGuardrailsIntegrity(
      options.guardrailsPolicy ?? SHIPPED_GUARDRAILS,
    );
    this.guardrailsPolicy = this.guardrailsPolicyDocument as unknown as Record<string, unknown>;
    this.scratchRoot = options.scratchRoot ?? tmpdir();
  }

  async activate(
    manifestInput: unknown,
    activation: IsolatedActivationOptions,
  ): Promise<IsolatedPluginInstance> {
    const manifest = parseManifest(manifestInput);
    const scratchDir = await mkdtemp(join(this.scratchRoot, "do-sift-iso-"));
    const bundleDir = join(scratchDir, "bundle");
    let instance: IsolatedPluginInstance | undefined;
    try {
      const bundled = await bundleChildWithPlugin({
        pluginSource: activation.modulePath,
        entryExport: manifest.entry,
        outDir: bundleDir,
        name: "child",
      });
      instance = new IsolatedPluginInstance(
        this,
        manifest,
        {
          childEntry: bundled.entryModule,
          pluginEntry: bundled.entryModule,
          pluginDir: bundled.dir,
        },
        scratchDir,
        activation,
      );
      await instance.activate();
      this.instances.add(instance);
      return instance;
    } catch (error) {
      // The failed instance was never handed out, so its child would be an
      // unmanaged orphan: stop it before dropping the scratch directory.
      if (instance !== undefined) await instance.deactivate().catch(() => undefined);
      await rm(scratchDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  /** Deactivate every instance; each one removes its own scratch directory. */
  async close(): Promise<void> {
    for (const instance of [...this.instances]) {
      await instance.deactivate();
      this.instances.delete(instance);
    }
  }
}
