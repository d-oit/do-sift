/**
 * Versioned stdio JSON protocol for the isolated plugin host (plan 125, R-04).
 *
 * One plugin runs in its own Node child process. Every byte that crosses the
 * pipe is a single newline-terminated JSON frame matching one of the schemas
 * below, and nothing but plain JSON ever crosses: no host object handles, no
 * functions, no `process.env`. Requests flow parent→child (`activate`,
 * `deactivate`, `invoke`) and broker requests flow child→parent for the
 * capability methods the kernel mediates (`logger.*`, `events.emit`,
 * `network.*`, `secrets.*`, `guardrails.*`).
 *
 * The child imports only `zod` at runtime; kernel types are type-only so the
 * plugin child never pulls the kernel's `.js`-specifier module graph under the
 * permission model.
 */
import { z } from "zod";
import type { PluginKind, PluginManifest } from "@do-sift/kernel";

/**
 * Captured before any plugin code can run: a plugin that reassigns
 * `JSON.stringify`/`JSON.parse` inside its own child realm must not be able to
 * steer or corrupt the protocol frames.
 */
const jsonParse = JSON.parse.bind(JSON);
const jsonStringify = JSON.stringify.bind(JSON);

export const ISOLATION_PROTOCOL_VERSION = "1" as const;
export const MAX_FRAME_BYTES = 1_048_576;

/** Mirrors `PluginKind` in `@do-sift/kernel` (asserted in protocol.test.ts). */
export const PLUGIN_KINDS = [
  "model",
  "search",
  "harness",
  "extractor",
  "storage",
  "policy",
  "auth",
  "ui",
] as const;

export const IsoErrorKind = z.enum([
  "protocol",
  "capability",
  "guardrail",
  "plugin",
  "import",
  "timeout",
  "limit",
  "crashed",
]);
export type IsoErrorKind = z.infer<typeof IsoErrorKind>;

export const IsoErrorPayload = z
  .object({ kind: IsoErrorKind, message: z.string().min(1).max(2048) })
  .strict();
export type IsoErrorPayload = z.infer<typeof IsoErrorPayload>;

/** Parent→child request methods (the host allowlist). */
export const HOST_METHODS = ["activate", "deactivate", "invoke"] as const;
export const HostMethod = z.enum(HOST_METHODS);
export type HostMethod = z.infer<typeof HostMethod>;

/** Child→parent capability broker methods. */
export const BROKER_METHODS = [
  "logger.info",
  "logger.warn",
  "events.emit",
  "network.assertHostAllowed",
  "secrets.assertNameAllowed",
  "secrets.resolve",
  "guardrails.check",
  "guardrails.assertAllowed",
] as const;
export const BrokerMethod = z.enum(BROKER_METHODS);
export type BrokerMethod = z.infer<typeof BrokerMethod>;

/**
 * Plugin instance methods that may be reached through `invoke`, per kind.
 * Mirrors the invokable provider methods the in-repo plugins expose; a caller
 * may narrow (never widen beyond its own explicit list) with `invokeAllowlist`.
 */
export const DEFAULT_INVOKE_METHODS: ReadonlyMap<PluginKind, readonly string[]> = new Map([
  ["model", ["complete", "estimateInputTokens"]],
  ["search", ["search"]],
  ["harness", ["run"]],
  ["extractor", ["extract"]],
  ["storage", []],
  ["policy", ["check", "assertAllowed"]],
  ["auth", ["authenticate"]],
  ["ui", []],
]);

export function defaultInvokeAllowlist(kind: PluginKind): readonly string[] {
  const methods = DEFAULT_INVOKE_METHODS.get(kind);
  if (methods === undefined) {
    throw new ProtocolError("invalid-frame", `no default invoke allowlist for plugin kind ${kind}`);
  }
  return methods;
}

export const FrameId = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/**
 * Frame params must be a plain JSON object. Non-object params (arrays,
 * scalars, null) are a protocol violation, never coerced.
 */
export const FrameParams = z.record(z.string(), z.unknown());

export const RequestFrame = z
  .object({
    v: z.literal(ISOLATION_PROTOCOL_VERSION),
    kind: z.literal("request"),
    id: FrameId,
    method: z.string().min(1).max(64),
    params: FrameParams,
  })
  .strict();
export type RequestFrame = z.infer<typeof RequestFrame>;

export const ResponseFrame = z.union([
  z
    .object({
      v: z.literal(ISOLATION_PROTOCOL_VERSION),
      kind: z.literal("response"),
      id: FrameId,
      ok: z.literal(true),
      result: z.unknown(),
    })
    .strict(),
  z
    .object({
      v: z.literal(ISOLATION_PROTOCOL_VERSION),
      kind: z.literal("response"),
      id: FrameId,
      ok: z.literal(false),
      error: IsoErrorPayload,
    })
    .strict(),
]);
export type ResponseFrame = z.infer<typeof ResponseFrame>;

/** First parent→child frame: everything the child needs to load the plugin. */
export const BootstrapFrame = z
  .object({
    v: z.literal(ISOLATION_PROTOCOL_VERSION),
    kind: z.literal("bootstrap"),
    manifest: z
      .object({
        name: z.string().min(1).max(64),
        kind: z.enum(PLUGIN_KINDS),
        entry: z.string().min(1).max(256),
        config: z.record(z.string(), z.unknown()),
      })
      .strict(),
    entryModule: z.string().min(1),
    invokeAllowlist: z.array(z.string().min(1).max(64)).max(64),
    guardrailsPolicy: z.record(z.string(), z.unknown()),
  })
  .strict();
export type BootstrapFrame = z.infer<typeof BootstrapFrame>;

/** First child→parent frame: the version handshake in the other direction. */
export const HelloFrame = z.union([
  z
    .object({
      v: z.literal(ISOLATION_PROTOCOL_VERSION),
      kind: z.literal("hello"),
      ok: z.literal(true),
      protocolVersion: z.literal(ISOLATION_PROTOCOL_VERSION),
    })
    .strict(),
  z
    .object({
      v: z.literal(ISOLATION_PROTOCOL_VERSION),
      kind: z.literal("hello"),
      ok: z.literal(false),
      error: IsoErrorPayload,
    })
    .strict(),
]);
export type HelloFrame = z.infer<typeof HelloFrame>;

export const Frame = z.union([RequestFrame, ResponseFrame, HelloFrame, BootstrapFrame]);
export type Frame = z.infer<typeof Frame>;

export type ProtocolErrorReason = "too-large" | "invalid-json" | "invalid-frame" | "unknown-method";

export class ProtocolError extends Error {
  readonly reason: ProtocolErrorReason;
  constructor(reason: ProtocolErrorReason, message: string) {
    super(message);
    this.name = "ProtocolError";
    this.reason = reason;
  }
}

/** Serialize one frame as a single JSON line, refusing frames over the cap. */
export function encodeFrame(frame: Frame): string {
  const line = jsonStringify(frame);
  if (Buffer.byteLength(line, "utf8") > MAX_FRAME_BYTES) {
    throw new ProtocolError("too-large", `frame exceeds ${MAX_FRAME_BYTES} bytes`);
  }
  return `${line}\n`;
}

/** Parse one JSON line into a validated protocol frame. */
export function parseFrameLine(line: string, maxBytes: number = MAX_FRAME_BYTES): Frame {
  const trimmed = line.endsWith("\r") ? line.slice(0, -1) : line;
  if (Buffer.byteLength(trimmed, "utf8") > maxBytes) {
    throw new ProtocolError("too-large", `frame exceeds ${maxBytes} bytes`);
  }
  let parsed: unknown;
  try {
    parsed = jsonParse(trimmed);
  } catch {
    throw new ProtocolError("invalid-json", "frame is not valid JSON");
  }
  const result = Frame.safeParse(parsed);
  if (!result.success) {
    throw new ProtocolError("invalid-frame", "frame does not match protocol v1");
  }
  return result.data;
}

function requireRequestFrame(line: string, maxBytes?: number): RequestFrame {
  const frame = parseFrameLine(line, maxBytes);
  if (frame.kind !== "request") {
    throw new ProtocolError("invalid-frame", `expected a request frame, got "${frame.kind}"`);
  }
  return frame;
}

/** Parse a parent→child request line; the method must be in the host allowlist. */
export function parseHostRequestLine(line: string, maxBytes?: number): RequestFrame {
  const frame = requireRequestFrame(line, maxBytes);
  if (!(HOST_METHODS as readonly string[]).includes(frame.method)) {
    throw new ProtocolError("unknown-method", `method not in host allowlist: ${frame.method}`);
  }
  return frame;
}

/** Parse a child→parent broker request line; the method must be a broker method. */
export function parseBrokerRequestLine(line: string, maxBytes?: number): RequestFrame {
  const frame = requireRequestFrame(line, maxBytes);
  if (!BrokerMethod.safeParse(frame.method).success) {
    throw new ProtocolError("unknown-method", `method not in broker allowlist: ${frame.method}`);
  }
  return frame;
}

export function requestFrame(
  id: number,
  method: string,
  params: Record<string, unknown>,
): RequestFrame {
  return { v: ISOLATION_PROTOCOL_VERSION, kind: "request", id, method, params };
}

export function okResponse(id: number, result: unknown): ResponseFrame {
  return { v: ISOLATION_PROTOCOL_VERSION, kind: "response", id, ok: true, result };
}

export function errorResponse(id: number, error: IsoErrorPayload): ResponseFrame {
  return { v: ISOLATION_PROTOCOL_VERSION, kind: "response", id, ok: false, error };
}

/** Build the bootstrap frame from an already validated manifest. */
export function bootstrapFrame(
  manifest: PluginManifest,
  entryModule: string,
  invokeAllowlist: readonly string[],
  guardrailsPolicy: Record<string, unknown>,
): BootstrapFrame {
  return {
    v: ISOLATION_PROTOCOL_VERSION,
    kind: "bootstrap",
    manifest: {
      name: manifest.name,
      kind: manifest.kind,
      entry: manifest.entry,
      config: manifest.config,
    },
    entryModule,
    invokeAllowlist: [...invokeAllowlist],
    guardrailsPolicy,
  };
}
