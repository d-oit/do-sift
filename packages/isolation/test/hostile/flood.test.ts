import { afterEach, describe, expect, it } from "vitest";
import type { IsolatedPluginHost, IsolatedPluginInstance } from "../../src/host.js";
import { rejectionOf } from "../helpers.js";
import { activateHostile, hostileHost } from "./harness.js";

const TWO_MIB = 2 * 1024 * 1024;

describe("hostile fixture: output flood and oversized frames", () => {
  let host: IsolatedPluginHost | undefined;
  let instance: IsolatedPluginInstance | undefined;

  afterEach(async () => {
    if (host !== undefined) await host.close();
    await instance?.dispose();
    host = undefined;
    instance = undefined;
  });

  it("kills a child that floods stdout past the output cap", async () => {
    host = hostileHost({ maxOutputBytes: 32 * 1024 });
    const error = await rejectionOf(
      activateHostile(host, {
        name: "flood-stdout",
        entry: "createHostilePlugin",
        file: "stdout-flood.mjs",
        invokeAllowlist: ["probe"],
        config: { bytes: TWO_MIB, stream: "stdout" },
      }),
    );
    expect(error.kind).toBe("limit");
    expect(error.message).toMatch(/output exceeded/u);
  });

  it("kills a child that floods stderr past the output cap", async () => {
    host = hostileHost({ maxOutputBytes: 32 * 1024 });
    const error = await rejectionOf(
      activateHostile(host, {
        name: "flood-stderr",
        entry: "createHostilePlugin",
        file: "stdout-flood.mjs",
        invokeAllowlist: ["probe"],
        config: { bytes: TWO_MIB, stream: "stderr" },
      }),
    );
    expect(error.kind).toBe("limit");
    expect(error.message).toMatch(/output exceeded/u);
  });

  it("refuses an oversized response frame instead of forwarding it", async () => {
    host = hostileHost();
    instance = await activateHostile(host, {
      name: "oversize-frame",
      entry: "createHostilePlugin",
      file: "oversize-frame.mjs",
      invokeAllowlist: ["flood"],
      config: { bytes: TWO_MIB },
    });

    const error = await rejectionOf(instance.invoke("flood", []));
    expect(error.kind).toBe("limit");
    expect(error.message).toMatch(/frame exceeds/u);
    // The refusal is a normal protocol error: the child is still alive.
    expect(instance.lifecycle).toBe("live");
  });
});
