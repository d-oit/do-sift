/**
 * Isolated plugin child entry (plan 125, R-04).
 *
 * Spawned by `IsolatedPluginHost` as
 * `node --permission --disallow-code-generation-from-strings
 *  --allow-fs-read=<plugin dir> --allow-fs-read=<isolation package>
 *  --allow-fs-read=<zod> --max-old-space-size=<n> child-main.ts|js`.
 *
 * The child reads one bootstrap frame from stdin, imports the plugin module
 * from inside the allowlisted root, builds a `PluginContext` whose members are
 * broker proxies (every call is a request frame to the parent and a response
 * frame back — the child never sees a raw resolver, never reads
 * `process.env`), and then serves parent requests until EOF or `deactivate`.
 * Errors leave as typed frames with no stack trace and no host path.
 */
import { readSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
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
  type RequestFrame,
} from "./protocol.js";
import { ownParam, parseChildLine } from "./child-protocol.js";
import type { IsoErrorKind } from "./protocol.js";

/** Captured at load time so plugin mutations of intrinsics cannot reach the host loop. */
const nativeParse = JSON.parse.bind(JSON);
const nativeIsArray = Array.isArray;

const STDIN_FD = 0;
/** Frames leave on fd 3 so plugin console output (stdout/stderr) cannot corrupt them. */
const FRAME_FD = 3;
const CHUNK_BYTES = 65_536;
const MAX_ERROR_MESSAGE = 500;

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

/** Replace host paths so no error message leaks the filesystem layout. */
export function scrubMessage(message: string, entryModule: string): string {
  const pluginDir = dirname(entryModule);
  let cleaned = message.split(entryModule).join("<plugin>");
  cleaned = cleaned.split(pluginDir).join("<plugin>");
  cleaned = cleaned.replace(/(?:[A-Za-z]:[\\/]|\/)[^\s"'`),]+/gu, "<path>");
  return cleaned.replace(/\s+/gu, " ").trim().slice(0, MAX_ERROR_MESSAGE) || "plugin error";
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
  const call = (method: string, params: Record<string, unknown>): unknown => {
    const outcome = brokerCall(method, params);
    if (!outcome.ok) throw brokerError(outcome.error);
    return outcome.result;
  };
  const config = bootstrap.manifest.config;
  return {
    pluginName: bootstrap.manifest.name,
    kind: bootstrap.manifest.kind,
    config,
    logger: {
      info: (message) => ignore(call("logger.info", { message: String(message) })),
      warn: (message) => ignore(call("logger.warn", { message: String(message) })),
    },
    events: {
      emit: (type, payload) =>
        ignore(call("events.emit", { type: String(type), payload: { ...payload } })),
    },
    network: {
      assertHostAllowed: (host) =>
        ignore(call("network.assertHostAllowed", { host: String(host) })),
    },
    secrets: {
      assertNameAllowed: (name) =>
        ignore(call("secrets.assertNameAllowed", { name: String(name) })),
      resolve: async (name) => String(call("secrets.resolve", { name: String(name) })),
    },
    guardrails: {
      policy: bootstrap.guardrailsPolicy as unknown as GuardrailsPolicy,
      check: (request: GuardrailRequest = {}) =>
        call("guardrails.check", { request: { ...request } }) as GuardrailDecision,
      assertAllowed: (request: GuardrailRequest = {}) =>
        ignore(call("guardrails.assertAllowed", { request: { ...request } })),
    },
  };
}

function respondHelloError(error: IsoErrorPayload): never {
  writeFrame({ v: "1", kind: "hello", ok: false, error });
  process.exit(1);
}

function respond(id: number, result: unknown, entryModule: string): void {
  try {
    writeFrame(okResponse(id, result === undefined ? null : result));
  } catch (error) {
    writeFrame(errorResponse(id, errorPayload(error, "limit", entryModule)));
  }
}

async function main(): Promise<void> {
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

  const { entryModule, manifest } = bootstrap;
  let module: Record<string, unknown>;
  try {
    module = (await import(pathToFileURL(entryModule).href)) as Record<string, unknown>;
  } catch (error) {
    respondHelloError(errorPayload(error, "import", entryModule));
  }
  const factory = module[manifest.entry];
  if (typeof factory !== "function") {
    respondHelloError({
      kind: "import",
      message: `entry export "${manifest.entry}" is not a factory function`,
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
        respond(request.id, null, entryModule);
      } catch (error) {
        writeFrame(errorResponse(request.id, errorPayload(error, "plugin", entryModule)));
      }
      continue;
    }

    if (request.method === "deactivate") {
      try {
        await instance.deactivate();
        respond(request.id, null, entryModule);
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
    const fn = (instance as unknown as Record<string, unknown>)[method];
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
      respond(request.id, result, entryModule);
    } catch (error) {
      writeFrame(errorResponse(request.id, errorPayload(error, "plugin", entryModule)));
    }
  }
}

void main();
