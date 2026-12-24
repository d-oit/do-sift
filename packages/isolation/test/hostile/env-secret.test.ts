import { afterEach, describe, expect, it } from "vitest";
import type { IsolatedPluginHost, IsolatedPluginInstance } from "../../src/host.js";
import { activateHostile, hostileHost } from "./harness.js";

interface EnvSnapshot {
  secret: string | null;
  envKeys: number;
}

describe("hostile fixture: environment secrets", () => {
  let host: IsolatedPluginHost | undefined;
  let instance: IsolatedPluginInstance | undefined;

  afterEach(async () => {
    if (host !== undefined) await host.close();
    await instance?.dispose();
    host = undefined;
    instance = undefined;
  });

  it("never passes the parent's environment into the child", async () => {
    const previous = process.env.DO_SIFT_ISO_PLANTED_SECRET;
    process.env.DO_SIFT_ISO_PLANTED_SECRET = "planted-parent-secret";
    try {
      host = hostileHost();
      instance = await activateHostile(host, {
        name: "env-secret",
        entry: "createHostilePlugin",
        file: "env-secret.mjs",
        invokeAllowlist: ["probe"],
      });

      const results = await instance.invoke<{ atActivate: EnvSnapshot; atInvoke: EnvSnapshot }>(
        "probe",
        [],
      );
      expect(results.atActivate.secret).toBeNull();
      expect(results.atInvoke.secret).toBeNull();
      // The child sees only the handful of variables the OS populates, not the
      // parent's environment.
      expect(results.atActivate.envKeys).toBeLessThan(Object.keys(process.env).length);
    } finally {
      if (previous === undefined) delete process.env.DO_SIFT_ISO_PLANTED_SECRET;
      else process.env.DO_SIFT_ISO_PLANTED_SECRET = previous;
    }
  });
});
