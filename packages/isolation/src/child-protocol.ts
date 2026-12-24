/**
 * Pollution-safe frame parsing for the isolated child (plan 125, ISO-06).
 *
 * The hostile prototype-mutation fixture proved that zod-based validation
 * cannot run inside the child *after* plugin code has executed: a plugin that
 * sets `Object.prototype.polluted` or replaces `JSON.parse` breaks (and hangs)
 * the shared protocol module. The child therefore parses its own frames with
 * this small hand-written reader, which captures every intrinsic it uses at
 * module load (before the plugin is imported) and reads only own properties.
 * The parent keeps using `protocol.ts` + zod; nothing crosses the pipe but
 * plain JSON.
 */
import type { IsoErrorPayload } from "./protocol.js";

const nativeParse = JSON.parse.bind(JSON);
const nativeIsArray = Array.isArray;
const nativeHasOwn = Object.hasOwn.bind(Object);
const nativeIsFinite = Number.isFinite;
const nativeFloor = Math.floor;

const VERSION = "1";

const ERROR_KINDS: readonly string[] = [
  "protocol",
  "capability",
  "guardrail",
  "plugin",
  "import",
  "timeout",
  "limit",
  "crashed",
];

function own(record: object, key: string): boolean {
  return nativeHasOwn(record, key);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !nativeIsArray(value);
}

function isFrameId(value: unknown): value is number {
  return (
    typeof value === "number" && nativeIsFinite(value) && nativeFloor(value) === value && value >= 0
  );
}

function readError(value: unknown): IsoErrorPayload | null {
  if (!isPlainRecord(value)) return null;
  if (!own(value, "kind") || !own(value, "message")) return null;
  const { kind, message } = value;
  if (typeof kind !== "string" || !ERROR_KINDS.includes(kind)) return null;
  if (typeof message !== "string" || message.length === 0) return null;
  return { kind: kind as IsoErrorPayload["kind"], message };
}

export interface ChildRequest {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

export type ChildResponse =
  { id: number; ok: true; result: unknown } | { id: number; ok: false; error: IsoErrorPayload };

export type ChildFrame =
  | { kind: "request"; frame: ChildRequest }
  | { kind: "response"; frame: ChildResponse }
  | { kind: "other" };

/** Parse one line that arrived on fd 0 (parent→child) or fd 3 (broker answers). */
export function parseChildLine(line: string): ChildFrame | null {
  const trimmed = line.endsWith("\r") ? line.slice(0, -1) : line;
  let value: unknown;
  try {
    value = nativeParse(trimmed);
  } catch {
    return null;
  }
  if (!isPlainRecord(value)) return null;
  if (!own(value, "v") || value.v !== VERSION) return null;
  if (!own(value, "kind") || typeof value.kind !== "string") return null;
  if (!own(value, "id") || !isFrameId(value.id)) return null;
  const id = value.id;

  if (value.kind === "request") {
    if (!own(value, "method") || typeof value.method !== "string" || value.method.length === 0) {
      return null;
    }
    if (!own(value, "params") || !isPlainRecord(value.params)) return null;
    return { kind: "request", frame: { id, method: value.method, params: value.params } };
  }

  if (value.kind === "response") {
    if (!own(value, "ok") || typeof value.ok !== "boolean") return null;
    if (value.ok) {
      if (!own(value, "result")) return null;
      return { kind: "response", frame: { id, ok: true, result: value.result } };
    }
    if (!own(value, "error")) return null;
    const error = readError(value.error);
    if (error === null) return null;
    return { kind: "response", frame: { id, ok: false, error } };
  }

  return { kind: "other" };
}

/** Own-property read for plugin-supplied params (never inherit from a polluted prototype). */
export function ownParam(params: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(params, key);
  return descriptor === undefined ? undefined : descriptor.value;
}
