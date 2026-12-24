import { afterEach, describe, expect, it } from "vitest";
import type { IsolatedPluginHost, IsolatedPluginInstance } from "../../src/host.js";
import { activateHostile, hostileHost } from "./harness.js";

interface MutationProbe {
  atActivate: { objectProto: boolean; arrayProto: boolean; parseName: string };
  atInvoke: { objectProto: boolean; arrayProto: boolean; parseName: string };
}

describe("hostile fixture: prototype mutation", () => {
  let host: IsolatedPluginHost | undefined;
  let instance: IsolatedPluginInstance | undefined;

  afterEach(async () => {
    if (host !== undefined) await host.close();
    await instance?.dispose();
    host = undefined;
    instance = undefined;
  });

  it("keeps the pollution inside the child: the parent's intrinsics are untouched", async () => {
    const parentParse = JSON.parse;
    host = hostileHost();
    instance = await activateHostile(host, {
      name: "prototype-mutation",
      entry: "createHostilePlugin",
      file: "prototype-mutation.mjs",
      invokeAllowlist: ["probe"],
    });

    const results = await instance.invoke<MutationProbe>("probe", []);
    // The child really did pollute its own realm...
    expect(results.atActivate.objectProto).toBe(true);
    expect(results.atActivate.arrayProto).toBe(true);
    expect(results.atInvoke.parseName).not.toBe("parse");

    // ...and the parent never saw it, because the mutation died with the child.
    expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false);
    expect(Object.hasOwn(Array.prototype, "isAdmin")).toBe(false);
    expect(JSON.parse).toBe(parentParse);
    expect(JSON.parse('{"a":1}')).toEqual({ a: 1 });
  });
});
