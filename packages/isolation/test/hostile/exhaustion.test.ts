import { afterEach, describe, expect, it } from "vitest";
import type { IsolatedPluginHost, IsolatedPluginInstance } from "../../src/host.js";
import { rejectionOf } from "../helpers.js";
import { activateHostile, hostileHost } from "./harness.js";

describe("hostile fixture: CPU and memory exhaustion", () => {
  let host: IsolatedPluginHost | undefined;
  let instance: IsolatedPluginInstance | undefined;

  afterEach(async () => {
    if (host !== undefined) await host.close();
    await instance?.dispose();
    host = undefined;
    instance = undefined;
  });

  it("kills a CPU spin past the wall clock and reports a timeout", async () => {
    host = hostileHost({ wallClockMs: 400 });
    instance = await activateHostile(host, {
      name: "cpu-spin",
      entry: "createHostilePlugin",
      file: "cpu-spin.mjs",
      invokeAllowlist: ["spin"],
    });

    const started = Date.now();
    const error = await rejectionOf(instance.invoke("spin", []));
    expect(error.kind).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(instance.lifecycle).toBe("crashed");
  });

  it("contains a heap hog past --max-old-space-size", async () => {
    host = hostileHost({ maxHeapMb: 32 });
    instance = await activateHostile(host, {
      name: "heap-hog",
      entry: "createHostilePlugin",
      file: "heap-hog.mjs",
      invokeAllowlist: ["hog"],
    });

    const error = await rejectionOf(instance.invoke("hog", []));
    expect(error.kind).toBe("crashed");
    expect(error.message).toMatch(/plugin child exited/u);
    expect(instance.lifecycle).toBe("crashed");
  });
});
