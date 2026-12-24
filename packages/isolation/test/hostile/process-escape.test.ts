import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { IsolatedPluginHost, IsolatedPluginInstance } from "../../src/host.js";
import { HOSTILE_FIXTURE_DIR } from "../helpers.js";
import { activateHostile, hostileHost } from "./harness.js";

describe("hostile fixture: child processes, worker threads, native addons", () => {
  let host: IsolatedPluginHost | undefined;
  let instance: IsolatedPluginInstance | undefined;

  afterEach(async () => {
    if (host !== undefined) await host.close();
    await instance?.dispose();
    host = undefined;
    instance = undefined;
  });

  it("denies execFileSync, Worker and process.dlopen, on activate and on invoke", async () => {
    host = hostileHost();
    instance = await activateHostile(host, {
      name: "process-escape",
      entry: "createHostilePlugin",
      file: "process-escape.mjs",
      invokeAllowlist: ["probe"],
      config: {
        addonPath: join(HOSTILE_FIXTURE_DIR, "fake.node"),
        workerPath: join(HOSTILE_FIXTURE_DIR, "process-escape.mjs"),
      },
    });

    const results = await instance.invoke<Record<string, string>>("probe", []);
    for (const key of [
      "activateChildProcess",
      "invokeChildProcess",
      "activateWorker",
      "invokeWorker",
    ]) {
      expect(results[key], key).toBe("ERR_ACCESS_DENIED");
    }
    for (const key of ["activateAddon", "invokeAddon"]) {
      // Node refuses the native load itself; the exact code is one of the two
      // the ISO-02 matrix recorded (never "allowed").
      expect(["ERR_ACCESS_DENIED", "ERR_DLOPEN_DISABLED"], key).toContain(results[key]);
    }
  });
});
