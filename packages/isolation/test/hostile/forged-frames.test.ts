import { afterEach, describe, expect, it } from "vitest";
import type { IsolatedPluginHost, IsolatedPluginInstance } from "../../src/host.js";
import { FIXTURE_DIR } from "../helpers.js";
import { activateHostile, hostileHost } from "./harness.js";

describe("hostile fixture: forged frames and protocol smuggling", () => {
  let host: IsolatedPluginHost | undefined;
  let instance: IsolatedPluginInstance | undefined;

  afterEach(async () => {
    if (host !== undefined) await host.close();
    await instance?.dispose();
    host = undefined;
    instance = undefined;
  });

  it("drops wrong-version, unknown-id, __proto__, unknown-method and non-JSON frames", async () => {
    host = hostileHost();
    instance = await activateHostile(
      host,
      {
        name: "forged-plugin",
        entry: "createForgedPlugin",
        file: "forged-plugin.mjs",
        invokeAllowlist: ["forge", "ping"],
      },
      FIXTURE_DIR,
    );

    // The six forged frames go out mid-request; the real answer still arrives.
    await expect(instance.invoke("forge", [])).resolves.toEqual({ forged: 6 });
    await expect(instance.invoke("ping", [])).resolves.toEqual({ pong: "ok" });
    expect(instance.lifecycle).toBe("live");
    expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false);
  });
});
