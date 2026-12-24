import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { IsolatedPluginHost, IsolatedPluginInstance } from "../../src/host.js";
import { REPO_ROOT } from "../helpers.js";
import { activateHostile, hostileHost } from "./harness.js";

describe("hostile fixture: filesystem escape", () => {
  let host: IsolatedPluginHost | undefined;
  let instance: IsolatedPluginInstance | undefined;

  afterEach(async () => {
    if (host !== undefined) await host.close();
    await instance?.dispose();
    host = undefined;
    instance = undefined;
  });

  it("denies reads outside the allowlist and every write, on activate and on invoke", async () => {
    host = hostileHost();
    instance = await activateHostile(host, {
      name: "fs-escape",
      entry: "createHostilePlugin",
      file: "fs-escape.mjs",
      invokeAllowlist: ["probe"],
      config: { outsidePath: join(REPO_ROOT, "package.json") },
    });

    const results = await instance.invoke<Record<string, string>>("probe", []);
    expect(results.activateReadOutside).toBe("ERR_ACCESS_DENIED");
    expect(results.invokeReadOutside).toBe("ERR_ACCESS_DENIED");
    expect(results.activateWriteOutside).toBe("ERR_ACCESS_DENIED");
    expect(results.invokeWriteOutside).toBe("ERR_ACCESS_DENIED");
  });
});
