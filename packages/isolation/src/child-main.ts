/**
 * Isolated plugin child entry (plan 125, R-04).
 *
 * Spawned by `IsolatedPluginHost` as
 * `node --permission --disallow-code-generation-from-strings
 *  --allow-fs-read=<bundle dir> --max-old-space-size=<n> <bundle.mjs>`.
 * The generated bundle imports the plugin factory statically and hands it to
 * `runChild`, so the child never imports a path from the wire and never
 * resolves a function by a dynamic property name.
 *
 * The child reads one bootstrap frame from stdin, builds a `PluginContext`
 * whose members are broker proxies (every call is a request frame to the parent
 * and a response frame back — the child never sees a raw resolver, never reads
 * `process.env`), and then serves parent requests until EOF or `deactivate`.
 * Errors leave as typed frames with no stack trace and no host path.
 */
import { readSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { GuardrailDecision, GuardrailRequest, GuardrailsPolicy } from "@do-sift/contracts";
import type { PluginContext, PluginFactory, PluginInstance } from "@do-sift/kernel";
import {
  BootstrapFrame,
  encodeFrame,
  errorResponse,
  HOST_METHODS,
  okResponse,
  requestFrame,
  type Frame,
  type IsoErrorPayload,
  type IsoErrorKind,
  type RequestFrame,
} from "./protocol.js";
import { ownParam, parseChildLine } from "./child-protocol.js";

/** Captured at load time so plugin mutations of intrinsics cannot reach the host loop. */
const nativeParse = JSON.parse.bind(JSON);
const nativeIsArray = Array.isArray;

const STDIN_FD = 0;
/** Frames leave on fd 3 so plugin console output (stdout/stderr) cannot corrupt them. */
const FRAME_FD = 3;
const CHUNK_BYTES = 65_536;
const MAX_ERROR_MESSAGE = 500;

const ABSOLUTE_PATH = /(?:[A-Za-z]:[\\/]|\/)[^\s"'`),]+/u;

let pendingInput = "";
let nextBrokerId = 1;

/** Blocking line read from fd 0; null on EOF. Bytes are read in chunks. */
function takeLine(): string | null {
  for (;;) {
    const newline = pendingInput.indexOf("\n");
    if (newline !== -1) {
      const line = pendingInput.slice(0, newline);
      pendingInput = pendingInput.slice(newline + 1);
      return line;
    }
    const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
    let read = 0;
    try {
      read = readSync(STDIN_FD, chunk, 0, CHUNK_BYTES, null);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EAGAIN") continue;
      return null;
    }
    if (read === 0) return null;
    pendingInput += chunk.toString("utf8", 0, read);
  }
}

function writeFrame(frame: Frame): void {
  const bytes = Buffer.from(encodeFrame(frame), "utf8");
  let offset = 0;
  while (offset < bytes.length) {
    offset += writeSync(FRAME_FD, bytes, offset, bytes.length - offset);
  }
}

function scrubToken(token: string, entryModule: string, pluginDir: string): string {
  let value = token;
  if (entryModule.length > 0) value = value.split(entryModule).join("<plugin>");
  if (pluginDir.length > 0) value = value.split(pluginDir).join("<plugin>");
  if (ABSOLUTE_PATH.test(value)) return "<path>";
  return value;
}

/** Replace host paths so no error message leaks the filesystem layout. */
export function scrubMessage(message: string, entryModule: string): string {
  const pluginDir = dirname(entryModule);
  const tokens: string[] = [];
  for (const token of message.split(/\s+/u)) {
    if (token.length === 0) continue;
    tokens.push(scrubToken(token, entryModule, pluginDir));
  }
  const joined = tokens.join(" ");
  return joined.slice(0, MAX_ERROR_MESSAGE) || "plugin error";
}

function errorPayload(error: unknown, kind: IsoErrorKind, entryModule: string): IsoErrorPayload {
  const raw = error instanceof Error ? error.message : String(error);
  const resolved = error instanceof BrokerRefusal ? error.isoKind : kind;
  return { kind: resolved, message: scrubMessage(raw, entryModule) };
}

type BrokerOutcome = { ok: true; result: unknown } | { ok: false; error: IsoErrorPayload };

/** One synchronous broker request/response round trip with the parent. */
function brokerCall(method: string, params: Record<string, unknown>): BrokerOutcome {
  const id = nextBrokerId;
  nextBrokerId += 1;
  writeFrame(requestFrame(id, method, params));
  for (;;) {
    const line = takeLine();
    if (line === null) {
      // The parent is gone: nothing left to serve.
      process.exit(0);
    }
    const parsed = parseChildLine(line);
    if (parsed === null || parsed.kind !== "response" || parsed.frame.id !== id) {
      // Anything that is not the answer to this request (plugin output noise,
      // a forged frame) is ignored.
      continue;
    }
    const frame = parsed.frame;
    return frame.ok ? { ok: true, result: frame.result } : { ok: false, error: frame.error };
  }
}

/** A broker refusal keeps the parent's error kind across the child boundary. */
class BrokerRefusal extends Error {
  readonly isoKind: IsoErrorKind;
  constructor(kind: IsoErrorKind, message: string) {
    super(message);
    this.isoKind = kind;
    this.name =
      kind === "capability"
        ? "CapabilityError"
        : kind === "guardrail"
          ? "GuardrailError"
          : "PluginBrokerError";
  }
}

function brokerError(error: IsoErrorPayload): Error {
  return new BrokerRefusal(error.kind, error.message);
}

function ignore(value: unknown): void {
  // Fire the request; a denial already throws in `call`.
  void value;
}

function buildContext(bootstrap: BootstrapFrame): PluginContext {
  function call(method: string, params: Record<string, unknown>): unknown {
    const outcome = brokerCall(method, params);
    if (!outcome.ok) throw brokerError(outcome.error);
    return outcome.result;
  }
  const config = bootstrap.manifest.config;
  return {
    pluginName: bootstrap.manifest.name,
    kind: bootstrap.manifest.kind,
    config,
    logger: {
      info: (message): void => {
        ignore(call("logger.info", { message: String(message) }));
      },
      warn: (message): void => {
        ignore(call("logger.warn", { message: String(message) }));
      },
    },
    events: {
      emit: (type, payload): void => {
        ignore(call("events.emit", { type: String(type), payload: { ...payload } }));
      },
    },
    network: {
      assertHostAllowed: (host): void => {
        ignore(call("network.assertHostAllowed", { host: String(host) }));
      },
    },
    secrets: {
      assertNameAllowed: (name): void => {
        ignore(call("secrets.assertNameAllowed", { name: String(name) }));
      },
      resolve: async (name) => String(call("secrets.resolve", { name: String(name) })),
    },
    guardrails: {
      policy: bootstrap.guardrailsPolicy as unknown as GuardrailsPolicy,
      check: (request: GuardrailRequest = {}) =>
        call("guardrails.check", { request: { ...request } }) as GuardrailDecision,
      assertAllowed: (request: GuardrailRequest = {}): void => {
        ignore(call("guardrails.assertAllowed", { request: { ...request } }));
      },
    },
  };
}

function respondHelloError(error: IsoErrorPayload): never {
  writeFrame({ v: "1", kind: "hello", ok: false, error });
  process.exit(1);
}

/**
 * Resolves once plugin output already buffered in stdout/stderr has been accepted
 * by the parent's pipes. The parent meters those bytes and kills past the output
 * cap; answering before the bytes are on the wire is a race the cap cannot win.
 */
function flushOutput(): Promise<void> {
  const waits: Array<Promise<void>> = [];
  for (const stream of [process.stdout, process.stderr]) {
    if (stream.writableNeedDrain || stream.writableLength > 0) {
      waits.push(waitForDrain(stream));
    }
  }
  return Promise.all(waits).then(() => undefined);
}

function waitForDrain(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise<void>((resolve) => {
    stream.once("drain", resolve);
    stream.once("error", resolve);
  });
}

async function respond(id: number, result: unknown, entryModule: string): Promise<void> {
  await flushOutput();
  try {
    writeFrame(okResponse(id, result === undefined ? null : result));
  } catch (error) {
    writeFrame(errorResponse(id, errorPayload(error, "limit", entryModule)));
  }
}

/** Own-property lookup without dynamic indexing: only a string allowlist reaches here. */
function findMethod(target: object, name: string): unknown {
  let holder: object | null = target;
  while (holder !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(holder, name);
    if (descriptor !== undefined) return descriptor.value;
    holder = Object.getPrototypeOf(holder) as object | null;
  }
  return undefined;
}

async function main(factory: unknown): Promise<void> {
  const bootstrapLine = takeLine();
  if (bootstrapLine === null) {
    writeFrame({
      v: "1",
      kind: "hello",
      ok: false,
      error: { kind: "protocol", message: "bootstrap frame missing" },
    });
    process.exit(1);
  }
  let bootstrap: BootstrapFrame;
  try {
    bootstrap = BootstrapFrame.parse(nativeParse(bootstrapLine));
  } catch {
    writeFrame({
      v: "1",
      kind: "hello",
      ok: false,
      error: { kind: "protocol", message: "bootstrap frame rejected" },
    });
    process.exit(1);
  }

  const { entryModule } = bootstrap;
  if (typeof factory !== "function") {
    respondHelloError({
      kind: "import",
      message: `entry export "${bootstrap.manifest.entry}" is not a factory function`,
    });
  }

  const context = buildContext(bootstrap);
  let instance: PluginInstance;
  try {
    instance = (factory as PluginFactory)(context);
    if (typeof instance?.activate !== "function" || typeof instance?.deactivate !== "function") {
      throw new Error("plugin factory did not return a PluginInstance");
    }
  } catch (error) {
    respondHelloError(errorPayload(error, "plugin", entryModule));
  }

  writeFrame({ v: "1", kind: "hello", ok: true, protocolVersion: "1" });

  for (;;) {
    const line = takeLine();
    if (line === null) process.exit(0);

    let request: RequestFrame;
    try {
      const parsed = parseChildLine(line);
      if (parsed === null || parsed.kind !== "request") {
        // Not a request frame: dropped, never answered.
        continue;
      }
      const frame = parsed.frame;
      if (!(HOST_METHODS as readonly string[]).includes(frame.method)) {
        writeFrame(
          errorResponse(frame.id, {
            kind: "protocol",
            message: `method not in host allowlist: ${frame.method}`,
          }),
        );
        continue;
      }
      request = {
        v: "1",
        kind: "request",
        id: frame.id,
        method: frame.method,
        params: frame.params,
      };
    } catch {
      continue;
    }

    if (request.method === "activate") {
      try {
        await instance.activate(context);
        await respond(request.id, null, entryModule);
      } catch (error) {
        writeFrame(errorResponse(request.id, errorPayload(error, "plugin", entryModule)));
      }
      continue;
    }

    if (request.method === "deactivate") {
      try {
        await instance.deactivate();
        await respond(request.id, null, entryModule);
      } catch (error) {
        writeFrame(errorResponse(request.id, errorPayload(error, "plugin", entryModule)));
      }
      process.exit(0);
    }

    // invoke: only allowlisted instance methods are reachable through the pipe.
    const method = ownParam(request.params, "method");
    const args = ownParam(request.params, "args");
    const argList = nativeIsArray(args) ? args : [];
    if (typeof method !== "string" || !bootstrap.invokeAllowlist.includes(method)) {
      writeFrame(
        errorResponse(request.id, {
          kind: "protocol",
          message: "invoke refused: method is not in the plugin's invoke allowlist",
        }),
      );
      continue;
    }
    const fn = findMethod(instance as object, method);
    if (typeof fn !== "function") {
      writeFrame(
        errorResponse(request.id, {
          kind: "plugin",
          message: `invoke refused: plugin exposes no method "${method}"`,
        }),
      );
      continue;
    }
    try {
      const result: unknown = await (fn as (...a: unknown[]) => unknown).apply(instance, argList);
      await respond(request.id, result, entryModule);
    } catch (error) {
      writeFrame(errorResponse(request.id, errorPayload(error, "plugin", entryModule)));
    }
  }
}

/** Entry called by the generated bundle with the statically imported factory. */
export function runChild(factory: unknown): void {
  void main(factory);
}
