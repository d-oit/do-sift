import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { IsolatedPluginHost, type IsolatedPluginInstance } from "../src/host.js";
import { FIXTURE_DIR, fixtureManifest, rejectionOf } from "./helpers.js";

interface Captured {
  logs: Array<{ level: string; message: string }>;
  events: Array<{ type: string; payload: Record<string, unknown> }>;
}

function collectingHost(secret: string): { host: IsolatedPluginHost; captured: Captured } {
  const captured: Captured = { logs: [], events: [] };
  const host = new IsolatedPluginHost({
    logger: {
      info: (message) => captured.logs.push({ level: "info", message }),
      warn: (message) => captured.logs.push({ level: "warn", message }),
    },
    events: { emit: (type, payload) => captured.events.push({ type, payload: { ...payload } }) },
    secretResolver: async (name) => (name === "API_TOKEN" ? secret : undefined),
  });
  return { host, captured };
}

const PROBE_MANIFEST = fixtureManifest({
  name: "probe-plugin",
  entry: "createProbePlugin",
  kind: "extractor",
  config: { greeting: "hi", nested: { n: 1 } },
  permissions: { networkHosts: ["api.example.com"], secrets: ["API_TOKEN"] },
});

async function activated(host: IsolatedPluginHost): Promise<IsolatedPluginInstance> {
  return host.activate(PROBE_MANIFEST, {
    modulePath: join(FIXTURE_DIR, "probe-plugin.mjs"),
    invokeAllowlist: ["probeState", "fetchSecret", "assertHost", "guardrailCheck"],
  });
}

describe("isolated child host and capability broker", () => {
  let instance: IsolatedPluginInstance | undefined;
  let host: IsolatedPluginHost | undefined;

  afterEach(async () => {
    if (host !== undefined) await host.close();
    await instance?.dispose();
    instance = undefined;
    host = undefined;
  });

  it("runs the plugin in its own process and serves the brokered activation calls", async () => {
    const context = collectingHost("top-secret");
    host = context.host;
    instance = await activated(host);

    expect(instance.currentPid).toBeTypeOf("number");
    expect(instance.currentPid).not.toBe(process.pid);
    expect(context.captured.logs).toContainEqual({ level: "info", message: "probe.activated" });
    expect(context.captured.events).toContainEqual({
      type: "probe.activated",
      payload: { plugin: "probe-plugin" },
    });
  });

  it("hands the child the manifest config and plugin name, never the host objects", async () => {
    const context = collectingHost("top-secret");
    host = context.host;
    instance = await activated(host);

    const state = await instance.invoke<{
      active: boolean;
      pluginName: string;
      kind: string;
      config: Record<string, unknown>;
      resolverType: string;
    }>("probeState", []);

    expect(state).toEqual({
      active: true,
      pluginName: "probe-plugin",
      kind: "extractor",
      config: { greeting: "hi", nested: { n: 1 } },
      resolverType: "function",
    });
  });

  it("returns the parent's secret through the broker without exposing the resolver", async () => {
    const context = collectingHost("s3cr3t-value");
    host = context.host;
    instance = await activated(host);

    await expect(instance.invoke<string>("fetchSecret", ["API_TOKEN"])).resolves.toBe(
      "s3cr3t-value",
    );
  });

  it("refuses a secret and a host the manifest does not allow", async () => {
    const context = collectingHost("s3cr3t-value");
    host = context.host;
    instance = await activated(host);

    const secret = await rejectionOf(instance.invoke("fetchSecret", ["OTHER_SECRET"]));
    expect(secret.kind).toBe("capability");
    expect(secret.message).toMatch(/OTHER_SECRET/u);

    await expect(instance.invoke("assertHost", ["api.example.com"])).resolves.toEqual({
      allowed: true,
    });
    const hostDenied = await rejectionOf(instance.invoke("assertHost", ["evil.example"]));
    expect(hostDenied.kind).toBe("capability");
    expect(hostDenied.message).toMatch(/evil\.example/u);
  });

  it("brokers the guardrails check the parent's policy decides", async () => {
    const context = collectingHost("s3cr3t-value");
    host = context.host;
    instance = await activated(host);

    const decision = await instance.invoke<{ decision: string; rule: string }>("guardrailCheck", [
      { capability: "browser", action: "navigate", host: "example.com" },
    ]);
    expect(decision.decision).toBe("deny");
    // The plugin declares no browser capability, so the parent refuses it by name.
    expect(decision.rule).toBe("unknown-capability");
  });

  it("refuses an invoke for a method outside the allowlist, and an unknown broker method", async () => {
    const context = collectingHost("s3cr3t-value");
    host = context.host;
    instance = await activated(host);

    const refused = await rejectionOf(instance.invoke("notAllowlisted", []));
    expect(refused.kind).toBe("protocol");
    expect(refused.message).toMatch(/invoke refused/u);

    // A method the instance does not expose at all is a plugin-level refusal.
    const missing = await rejectionOf(
      host
        .activate(fixtureManifest({ name: "probe-plugin", entry: "createProbePlugin" }), {
          modulePath: join(FIXTURE_DIR, "probe-plugin.mjs"),
          invokeAllowlist: ["notAllowlisted"],
        })
        .then((other) => {
          instance = other;
          return other.invoke("notAllowlisted", []);
        }),
    );
    expect(missing.kind).toBe("plugin");
    expect(missing.message).toMatch(/no method/u);
  });
});
