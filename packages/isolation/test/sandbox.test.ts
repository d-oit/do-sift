import { describe, expect, it } from "vitest";
import { parseManifest } from "@do-sift/kernel";
import {
  buildChildLaunch,
  DEFAULT_LIMITS,
  ISOLATION_MIN_NODE_MAJOR,
  isolationSupport,
  resolveLimits,
} from "../src/sandbox.js";

const manifest = parseManifest({
  name: "search-fixture",
  version: "0.1.0",
  apiVersion: "1",
  kind: "search",
  capabilities: [],
  permissions: { networkHosts: [], secrets: [] },
  config: {},
  entry: "createFixtureSearch",
  description: "fixture",
});

describe("sandbox launch policy", () => {
  it("builds a child argv with the permission model, fs allowlist and heap cap", () => {
    const launch = buildChildLaunch({
      nodePath: "C:/node/node.exe",
      entryModule: "D:/repo/packages/isolation/src/child-main.ts",
      pluginDir: "D:/repo/packages/plugins/plugin-search-fixture",
      manifest,
      platform: "win32",
      extraFsRead: ["D:/repo/packages/isolation", "D:/repo/node_modules/zod"],
      limits: { maxHeapMb: 96 },
    });

    expect(launch.command).toBe("C:/node/node.exe");
    expect(launch.args[0]).toBe("--permission");
    expect(launch.args).toContain("--disallow-code-generation-from-strings");
    expect(launch.args).toContain("--max-old-space-size=96");
    expect(launch.args).toContain("--allow-fs-read=D:/repo/packages/plugins/plugin-search-fixture");
    expect(launch.args).toContain("--allow-fs-read=D:/repo/packages/isolation");
    expect(launch.args).toContain("--allow-fs-read=D:/repo/node_modules/zod");
    // No escalation flags are ever passed.
    for (const flag of [
      "--allow-net",
      "--allow-child-process",
      "--allow-worker",
      "--allow-addons",
      "--allow-fs-write",
    ]) {
      expect(launch.args.some((arg) => arg === flag || arg.startsWith(`${flag}=`))).toBe(false);
    }
    expect(launch.args.at(-1)).toBe("D:/repo/packages/isolation/src/child-main.ts");
    expect(launch.cwd).toBe("D:/repo/packages/plugins/plugin-search-fixture");
  });

  it("scrubs the environment: a secret planted in the parent never reaches the child env", () => {
    const previous = process.env.ISO_SANDBOX_TEST_SECRET;
    process.env.ISO_SANDBOX_TEST_SECRET = "planted-parent-secret";
    try {
      const launch = buildChildLaunch({
        nodePath: "node",
        entryModule: "/repo/packages/isolation/src/child-main.ts",
        pluginDir: "/repo/packages/plugins/p",
        manifest,
        platform: "linux",
      });
      expect(launch.env).toEqual({});
      expect(Object.keys(launch.env)).toHaveLength(0);
      expect(JSON.stringify(launch.env)).not.toContain("planted-parent-secret");
      expect(launch.env.ISO_SANDBOX_TEST_SECRET).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.ISO_SANDBOX_TEST_SECRET;
      else process.env.ISO_SANDBOX_TEST_SECRET = previous;
    }
  });

  it("rejects an empty pluginDir or entry module and unknown platforms", () => {
    expect(() =>
      buildChildLaunch({
        nodePath: "node",
        entryModule: "",
        pluginDir: "/p",
        manifest,
        platform: "linux",
      }),
    ).toThrow(/entryModule/u);
    expect(() =>
      buildChildLaunch({
        nodePath: "node",
        entryModule: "/entry.ts",
        pluginDir: "",
        manifest,
        platform: "linux",
      }),
    ).toThrow(/pluginDir/u);
    expect(() =>
      buildChildLaunch({
        nodePath: "node",
        entryModule: "/entry.ts",
        pluginDir: "/p",
        manifest,
        platform: "freebsd" as NodeJS.Platform,
      }),
    ).toThrow(/platform/u);
  });
});

describe("isolation limits", () => {
  it("uses evidence-based defaults and applies bounded overrides", () => {
    expect(DEFAULT_LIMITS).toEqual({
      wallClockMs: 5_000,
      handshakeMs: 5_000,
      maxHeapMb: 128,
      maxOutputBytes: 1_048_576,
      maxFrameBytes: 1_048_576,
      maxRestarts: 2,
      shutdownGraceMs: 1_000,
    });
    expect(resolveLimits({ wallClockMs: 250, maxRestarts: 0 })).toMatchObject({
      wallClockMs: 250,
      maxRestarts: 0,
    });
    expect(resolveLimits().wallClockMs).toBe(DEFAULT_LIMITS.wallClockMs);
  });

  it("refuses invalid or unsafe limits", () => {
    expect(() => resolveLimits({ wallClockMs: 0 })).toThrow(/wallClockMs/u);
    expect(() => resolveLimits({ wallClockMs: -1 })).toThrow(/wallClockMs/u);
    expect(() => resolveLimits({ maxHeapMb: 4 })).toThrow(/maxHeapMb/u);
    expect(() => resolveLimits({ maxOutputBytes: 0 })).toThrow(/maxOutputBytes/u);
    expect(() => resolveLimits({ maxFrameBytes: 0 })).toThrow(/maxFrameBytes/u);
    expect(() => resolveLimits({ maxRestarts: -1 })).toThrow(/maxRestarts/u);
    expect(() => resolveLimits({ wallClockMs: 1.5 })).toThrow(/wallClockMs/u);
  });
});

describe("isolationSupport matrix", () => {
  it("matches the ISO-02 measured matrix on the pinned Node 26 runtime", () => {
    const matrix = isolationSupport("win32", "26.15.0");
    expect(matrix).toMatchObject({
      platform: "win32",
      nodeMajor: ISOLATION_MIN_NODE_MAJOR,
      fs: "denied",
      childProcess: "denied",
      worker: "denied",
      addons: "denied",
      codeGeneration: "denied",
      environment: "scrubbed",
      network: "denied",
      untrusted: true,
    });
  });

  it("names the network gap on Node runtimes without a network permission (Node 24)", () => {
    const matrix = isolationSupport("win32", "24.9.0");
    expect(matrix.network).toBe("gap");
    expect(matrix.untrusted).toBe(false);
    expect(matrix.fs).toBe("denied");
  });

  it("defaults to the running host runtime", () => {
    const matrix = isolationSupport();
    expect(matrix.platform).toBe(process.platform);
    expect(matrix.nodeMajor).toBe(Number.parseInt(process.versions.node, 10));
  });
});
