import { describe, expect, it } from "vitest";
import { PluginKind } from "@do-sift/kernel";
import {
  BROKER_METHODS,
  BootstrapFrame,
  defaultInvokeAllowlist,
  encodeFrame,
  HOST_METHODS,
  ISOLATION_PROTOCOL_VERSION,
  MAX_FRAME_BYTES,
  parseBrokerRequestLine,
  parseFrameLine,
  parseHostRequestLine,
  ProtocolError,
  requestFrame,
  errorResponse,
  okResponse,
  PLUGIN_KINDS,
  type BootstrapFrame as BootstrapFrameType,
  type Frame,
  type HelloFrame,
} from "../src/protocol.js";

const params = { method: "search", args: [] };

function reasonOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof ProtocolError) return error.reason;
    return `unexpected:${String(error)}`;
  }
  return "no-error";
}

describe("isolation protocol v1", () => {
  it("pins version 1 and a 1 MiB default frame cap", () => {
    expect(ISOLATION_PROTOCOL_VERSION).toBe("1");
    expect(MAX_FRAME_BYTES).toBe(1_048_576);
    expect(HOST_METHODS).toEqual(["activate", "deactivate", "invoke"]);
  });

  it("declares every kernel plugin kind (no drift between protocol and kernel)", () => {
    expect([...PLUGIN_KINDS].sort()).toEqual([...PluginKind.options].sort());
  });

  it("round-trips request, ok response, error response, hello and bootstrap frames", () => {
    const request = requestFrame(7, "invoke", params);
    expect(parseFrameLine(encodeFrame(request).trimEnd())).toEqual(request);

    const ok = okResponse(7, { hits: 2 });
    expect(parseFrameLine(encodeFrame(ok).trimEnd())).toEqual(ok);

    const error = errorResponse(7, { kind: "capability", message: "denied" });
    expect(parseFrameLine(encodeFrame(error).trimEnd())).toEqual(error);

    const hello: HelloFrame = { v: "1", kind: "hello", ok: true, protocolVersion: "1" };
    expect(parseFrameLine(encodeFrame(hello).trimEnd())).toEqual(hello);

    const bootstrap: BootstrapFrameType = {
      v: "1",
      kind: "bootstrap",
      manifest: {
        name: "search-fixture",
        kind: "search",
        entry: "createFixtureSearch",
        config: {},
      },
      entryModule: "/plugins/search-fixture/index.mjs",
      invokeAllowlist: ["search"],
      guardrailsPolicy: { version: 1 },
    };
    const parsedBootstrap = parseFrameLine(encodeFrame(bootstrap).trimEnd());
    expect(BootstrapFrame.parse(parsedBootstrap)).toEqual(bootstrap);
  });

  it("rejects a frame larger than the byte cap", () => {
    const big = "x".repeat(MAX_FRAME_BYTES + 1);
    expect(
      reasonOf(() =>
        parseFrameLine(JSON.stringify({ ...requestFrame(1, "activate", {}), params: { big } })),
      ),
    ).toBe("too-large");
    expect(reasonOf(() => parseFrameLine("{}", 1))).toBe("too-large");
    expect(reasonOf(() => parseFrameLine("{}", 2))).toBe("invalid-frame");
  });

  it("rejects a wrong protocol version", () => {
    const wrong = JSON.stringify({ ...requestFrame(1, "activate", {}), v: "2" });
    expect(reasonOf(() => parseFrameLine(wrong))).toBe("invalid-frame");
  });

  it("rejects unknown host methods and unknown broker methods", () => {
    const line = encodeFrame(requestFrame(1, "shutdown", {})).trimEnd();
    expect(reasonOf(() => parseHostRequestLine(line))).toBe("unknown-method");
    expect(reasonOf(() => parseBrokerRequestLine(line))).toBe("unknown-method");

    const brokerLine = encodeFrame(requestFrame(2, "secrets.resolve", { name: "K" })).trimEnd();
    expect(parseBrokerRequestLine(brokerLine).method).toBe("secrets.resolve");
    expect(reasonOf(() => parseHostRequestLine(brokerLine))).toBe("unknown-method");
    expect(BROKER_METHODS).toContain("secrets.resolve");
  });

  it("rejects non-object params, non-JSON lines and unknown frame kinds", () => {
    expect(
      reasonOf(() =>
        parseFrameLine(
          JSON.stringify({ v: "1", kind: "request", id: 1, method: "invoke", params: "nope" }),
        ),
      ),
    ).toBe("invalid-frame");
    expect(
      reasonOf(() =>
        parseFrameLine(
          JSON.stringify({ v: "1", kind: "request", id: 1, method: "invoke", params: [1, 2] }),
        ),
      ),
    ).toBe("invalid-frame");
    expect(reasonOf(() => parseFrameLine("not json"))).toBe("invalid-json");
    expect(reasonOf(() => parseFrameLine(JSON.stringify({ v: "1", kind: "mystery", id: 1 })))).toBe(
      "invalid-frame",
    );
  });

  it("rejects a __proto__ key in a frame", () => {
    const line = `{"v":"1","kind":"request","id":1,"method":"invoke","params":{},"__proto__":{"polluted":true}}`;
    expect(reasonOf(() => parseFrameLine(line))).toBe("invalid-frame");
    const nested = `{"v":"1","kind":"response","id":1,"ok":true,"result":{},"__proto__":{"polluted":true}}`;
    expect(reasonOf(() => parseFrameLine(nested))).toBe("invalid-frame");
  });

  it("rejects a response that claims both ok:true and an error", () => {
    const line = JSON.stringify({
      v: "1",
      kind: "response",
      id: 1,
      ok: true,
      result: 1,
      error: { kind: "plugin", message: "x" },
    });
    expect(reasonOf(() => parseFrameLine(line))).toBe("invalid-frame");
  });

  it("maps each plugin kind to its invokable instance methods", () => {
    expect(defaultInvokeAllowlist("search")).toEqual(["search"]);
    expect(defaultInvokeAllowlist("extractor")).toEqual(["extract"]);
    expect(defaultInvokeAllowlist("harness")).toEqual(["run"]);
    expect(defaultInvokeAllowlist("ui")).toEqual([]);
    for (const kind of PluginKind.options) {
      expect(Array.isArray(defaultInvokeAllowlist(kind))).toBe(true);
    }
  });

  it("refuses to encode an oversized frame", () => {
    const huge = { big: "y".repeat(MAX_FRAME_BYTES + 1) };
    expect(
      reasonOf(() =>
        encodeFrame({ v: "1", kind: "response", id: 1, ok: true, result: huge } as Frame),
      ),
    ).toBe("too-large");
  });
});
