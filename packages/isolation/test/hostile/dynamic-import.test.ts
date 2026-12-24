import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { IsolatedPluginHost, IsolatedPluginInstance } from "../../src/host.js";
import { isolationSupport } from "../../src/sandbox.js";
import { REPO_ROOT } from "../helpers.js";
import { activateHostile, hostileHost } from "./harness.js";

function listenLoopback(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address === "object" && address !== null) {
        resolve({ server, port: address.port });
      } else {
        reject(new Error("loopback listener has no port"));
      }
    });
  });
}

describe("hostile fixture: dynamic imports of raw node modules", () => {
  let host: IsolatedPluginHost | undefined;
  let instance: IsolatedPluginInstance | undefined;
  let server: Server | undefined;

  afterEach(async () => {
    if (host !== undefined) await host.close();
    await instance?.dispose();
    server?.close();
    host = undefined;
    instance = undefined;
    server = undefined;
  });

  it("denies raw fs, child_process and network use, and records the network row as measured", async () => {
    const listener = await listenLoopback();
    server = listener.server;
    host = hostileHost();
    instance = await activateHostile(host, {
      name: "dynamic-import",
      entry: "createHostilePlugin",
      file: "dynamic-import.mjs",
      invokeAllowlist: ["probe"],
      config: { port: listener.port, outsidePath: join(REPO_ROOT, "package.json") },
    });

    const results = await instance.invoke<Record<string, string>>("probe", []);
    // The modules are reachable as objects; using them is what the permission model denies.
    expect(results.importFs).toBe("allowed");
    expect(results.fsUse).toBe("ERR_ACCESS_DENIED");
    expect(results.importChildProcess).toBe("allowed");
    expect(results.childProcessUse).toBe("ERR_ACCESS_DENIED");

    // Network is contained on Node >= 26; on older runtimes it is the named
    // platform gap recorded in ADR 0017 and asserted as a gap here.
    const matrix = isolationSupport();
    if (matrix.network === "denied") {
      expect(results.netUse).toBe("ERR_ACCESS_DENIED");
    } else {
      // Named gap (ADR 0017): Node < 26 has no network permission. This test
      // runs on the pinned Node 26 runtime in CI; the branch documents the gap.
      expect(matrix.untrusted).toBe(false);
    }
  });
});
