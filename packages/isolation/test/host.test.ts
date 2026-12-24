import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { IsolatedPluginHost, type IsolatedPluginInstance } from "../src/host.js";
import { FIXTURE_DIR, fixtureManifest, rejectionOf } from "./helpers.js";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForDead(pid: number, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  for (;;) {
    if (!alive(pid)) return true;
    if (Date.now() - started > timeoutMs) return false;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("isolated plugin supervisor", () => {
  const hosts: IsolatedPluginHost[] = [];
  const instances: IsolatedPluginInstance[] = [];

  function makeHost(
    limits: ConstructorParameters<typeof IsolatedPluginHost>[0] = {},
  ): IsolatedPluginHost {
    const host = new IsolatedPluginHost({ logger: { info: () => {}, warn: () => {} }, ...limits });
    hosts.push(host);
    return host;
  }

  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.close();
    for (const instance of instances.splice(0)) await instance.dispose();
  });

  it("handshakes with a real child and round-trips an invoke", async () => {
    const host = makeHost();
    const instance = await host.activate(
      fixtureManifest({ name: "probe-plugin", entry: "createProbePlugin" }),
      { modulePath: join(FIXTURE_DIR, "probe-plugin.mjs"), invokeAllowlist: ["probeState"] },
    );
    instances.push(instance);

    const state = await instance.invoke<{ pluginName: string }>("probeState", []);
    expect(state.pluginName).toBe("probe-plugin");
    expect(instance.lifecycle).toBe("live");
    expect(instance.restartCount).toBe(0);
  });

  it("kills a plugin that spins past the wall clock and reports a timeout", async () => {
    const host = makeHost({ limits: { wallClockMs: 400 } });
    const instance = await host.activate(
      fixtureManifest({ name: "spin-plugin", entry: "createSpinPlugin" }),
      { modulePath: join(FIXTURE_DIR, "spin-plugin.mjs"), invokeAllowlist: ["spin"] },
    );
    instances.push(instance);
    const pid = instance.currentPid;
    expect(pid).toBeTypeOf("number");

    const started = Date.now();
    const error = await rejectionOf(instance.invoke("spin", []));
    const elapsed = Date.now() - started;

    expect(error.kind).toBe("timeout");
    expect(error.message).toMatch(/within 400 ms/u);
    expect(elapsed).toBeLessThan(5_000);
    expect(await waitForDead(pid ?? -1, 5_000)).toBe(true);
    expect(instance.lifecycle).toBe("crashed");
  });

  it("rejects a pending request with the aborted caller's signal", async () => {
    const host = makeHost({ limits: { wallClockMs: 5_000 } });
    const instance = await host.activate(
      fixtureManifest({ name: "spin-plugin", entry: "createSpinPlugin" }),
      { modulePath: join(FIXTURE_DIR, "spin-plugin.mjs"), invokeAllowlist: ["spin"] },
    );
    instances.push(instance);

    const controller = new AbortController();
    const pending = instance.invoke("spin", [], { signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    const error = await rejectionOf(pending);
    expect(error.kind).toBe("timeout");
    expect(error.message).toMatch(/aborted/u);
  });

  it("contains a crash, then restarts within the budget and refuses past it", async () => {
    const host = makeHost({ limits: { maxRestarts: 1, wallClockMs: 5_000 } });
    const instance = await host.activate(
      fixtureManifest({ name: "crash-plugin", entry: "createCrashPlugin" }),
      { modulePath: join(FIXTURE_DIR, "crash-plugin.mjs"), invokeAllowlist: ["crash", "ping"] },
    );
    instances.push(instance);

    const crashed = await rejectionOf(instance.invoke("crash", []));
    expect(crashed.kind).toBe("crashed");
    expect(crashed.message).toMatch(/code 7/u);

    // First crash costs no restart budget: the next invoke restarts the child.
    await expect(instance.invoke("ping", [])).resolves.toEqual({ pong: 1 });
    expect(instance.restartCount).toBe(1);
    expect(instance.lifecycle).toBe("live");

    const second = await rejectionOf(instance.invoke("crash", []));
    expect(second.kind).toBe("crashed");

    const refused = await rejectionOf(instance.invoke("ping", []));
    expect(refused.kind).toBe("crashed");
    expect(refused.message).toMatch(/restart budget/u);
    expect(instance.restartCount).toBe(1);
  });

  it("terminates the child on deactivate and leaves no process behind", async () => {
    const host = makeHost();
    const instance = await host.activate(
      fixtureManifest({ name: "probe-plugin", entry: "createProbePlugin" }),
      { modulePath: join(FIXTURE_DIR, "probe-plugin.mjs"), invokeAllowlist: ["probeState"] },
    );
    instances.push(instance);
    const pid = instance.currentPid;
    expect(pid).toBeTypeOf("number");

    await instance.deactivate();

    expect(instance.lifecycle).toBe("stopped");
    expect(await waitForDead(pid ?? -1, 5_000)).toBe(true);
    const after = await rejectionOf(instance.invoke("probeState", []));
    expect(after.kind).toBe("plugin");
    await instance.deactivate(); // idempotent
  });

  it("drops malformed and unsolicited frames without crashing the parent", async () => {
    const host = makeHost();
    const instance = await host.activate(
      fixtureManifest({ name: "forged-plugin", entry: "createForgedPlugin" }),
      {
        modulePath: join(FIXTURE_DIR, "forged-plugin.mjs"),
        invokeAllowlist: ["forge", "ping"],
      },
    );
    instances.push(instance);

    await expect(instance.invoke("forge", [])).resolves.toEqual({ forged: 6 });
    await expect(instance.invoke("ping", [])).resolves.toEqual({ pong: "ok" });
    expect(instance.lifecycle).toBe("live");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
