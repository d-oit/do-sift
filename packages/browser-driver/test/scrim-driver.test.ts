import { PassThrough } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CredentialTypingError } from "../src/credentials.js";
import { ScrimDriver } from "../src/scrim.js";

interface FakeServeChild {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  killed: boolean;
  exited: boolean;
  send(payload: unknown): void;
  exitWith(code: number | null, signal: NodeJS.Signals | null): void;
  emitError(error: Error): void;
  kill(signal?: NodeJS.Signals): boolean;
}

interface SpawnCall {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  child: FakeServeChild;
}

interface ExecCall {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

interface ServeRequest extends Record<string, unknown> {
  id?: number;
}

const control = vi.hoisted(() => ({
  spawns: [] as SpawnCall[],
  execs: [] as ExecCall[],
  spawnError: null as Error | null,
  serveRequests: [] as Array<{ at: number; request: ServeRequest; child: FakeServeChild }>,
  serveHandler: null as ((request: ServeRequest, child: FakeServeChild) => void) | null,
  execHandler: null as
    ((file: string, args: string[], env: NodeJS.ProcessEnv) => string | Error) | null,
}));

vi.mock("node:child_process", async () => {
  const { EventEmitter } = await import("node:events");
  const { PassThrough: MockPassThrough } = await import("node:stream");

  class FakeChild extends EventEmitter {
    readonly stdin = new MockPassThrough();
    readonly stdout = new MockPassThrough();
    readonly stderr = new MockPassThrough();
    killed = false;
    exited = false;

    send(payload: unknown): void {
      this.stdout.write(`${JSON.stringify(payload)}\n`);
    }

    exitWith(code: number | null, signal: NodeJS.Signals | null): void {
      if (this.exited) return;
      this.exited = true;
      this.emit("exit", code, signal);
    }

    emitError(error: Error): void {
      this.emit("error", error);
    }

    kill(signal?: NodeJS.Signals): boolean {
      this.killed = true;
      this.exitWith(null, signal ?? "SIGTERM");
      return true;
    }
  }

  return {
    spawn: (file: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => {
      const child = new FakeChild() as unknown as FakeServeChild;
      control.spawns.push({ file, args, env: options.env ?? {}, child });
      let buffer = "";
      child.stdin.on("data", (chunk: Buffer | string) => {
        buffer += String(chunk);
        for (;;) {
          const newline = buffer.indexOf("\n");
          if (newline === -1) break;
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line.trim() === "") continue;
          let request: ServeRequest;
          try {
            request = JSON.parse(line) as ServeRequest;
          } catch {
            continue;
          }
          control.serveRequests.push({ at: performance.now(), request, child });
          if (request.cmd === "quit") {
            child.exitWith(0, null);
            continue;
          }
          control.serveHandler?.(request, child);
        }
      });
      if (control.spawnError !== null) {
        const error = control.spawnError;
        queueMicrotask(() => child.emitError(error));
      }
      return child;
    },
    execFile: (
      file: string,
      args: string[],
      options: { env?: NodeJS.ProcessEnv },
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      const env = options.env ?? {};
      control.execs.push({ file, args, env });
      const result = control.execHandler?.(file, args, env) ?? "";
      if (result instanceof Error) {
        callback(result, "", result.message);
      } else {
        callback(null, result, "");
      }
    },
  };
});

function respond(child: FakeServeChild, request: ServeRequest, result: unknown): void {
  child.send({ id: request.id, ok: true, result });
}

function fail(child: FakeServeChild, request: ServeRequest, error: string): void {
  child.send({ id: request.id, ok: false, error });
}

interface FakeElement {
  info: Record<string, unknown>;
  value: string;
}

function pageHandler(
  elements: Map<string, FakeElement>,
  charCalls: Array<{ at: number; js: string }>,
): (request: ServeRequest, child: FakeServeChild) => void {
  return (request, child) => {
    if (request.cmd === "url") {
      respond(child, request, "");
      return;
    }
    if (request.cmd === "goto") {
      respond(child, request, { status: 200 });
      return;
    }
    if (request.cmd !== "eval") {
      respond(child, request, "");
      return;
    }
    const js = String(request.js ?? "");
    if (js.includes("window.scrollBy(0,")) {
      respond(child, request, "250");
      return;
    }
    if (js.includes("dispatchEvent")) {
      charCalls.push({ at: performance.now(), js });
      respond(child, request, "");
      return;
    }
    const match = /document\.querySelector\(("(?:[^"\\]|\\.)*")\)/.exec(js);
    const selector = match?.[1] === undefined ? undefined : String(JSON.parse(match[1]));
    const element = selector === undefined ? undefined : elements.get(selector);
    if (js.includes('getAttribute("aria-label")')) {
      if (selector === undefined || element === undefined) {
        respond(child, request, `ERR:not found: ${selector ?? "unknown"}`);
        return;
      }
      respond(child, request, JSON.stringify(element.info));
      return;
    }
    if (js.includes("el.value ?? el.textContent") && !js.includes("dispatchEvent")) {
      if (element === undefined) {
        respond(child, request, "ERR:not found");
        return;
      }
      respond(child, request, element.value);
      return;
    }
    respond(child, request, "");
  };
}

beforeEach(() => {
  control.spawns.length = 0;
  control.execs.length = 0;
  control.serveRequests.length = 0;
  control.spawnError = null;
  control.execHandler = null;
  control.serveHandler = (request, child) => {
    if (request.cmd === "url") respond(child, request, "");
  };
});

describe("ScrimDriver freshness and environment", () => {
  it("launches serve with the consent retry switch forced and closes the child", async () => {
    const previous = process.env.SCRIM_NO_CONSENT_RETRY;
    process.env.SCRIM_NO_CONSENT_RETRY = "0";
    try {
      const driver = await ScrimDriver.launch({
        scrimPath: "/fake/scrim",
        env: { SCRIM_NO_CONSENT_RETRY: "0", EXTRA: "1" },
      });
      const spawn = control.spawns[0];
      expect(spawn).toBeDefined();
      expect(spawn?.file).toBe("/fake/scrim");
      expect(spawn?.args).toEqual(["serve"]);
      expect(spawn?.env.SCRIM_NO_CONSENT_RETRY).toBe("1");
      expect(spawn?.env.EXTRA).toBe("1");
      await driver.close();
      expect(control.serveRequests.some((entry) => entry.request.cmd === "quit")).toBe(true);
      expect(spawn?.child.exited).toBe(true);
      await driver.close();
    } finally {
      if (previous === undefined) delete process.env.SCRIM_NO_CONSENT_RETRY;
      else process.env.SCRIM_NO_CONSENT_RETRY = previous;
    }
  });

  it("rejects a missing binary or an empty scrimPath", async () => {
    await expect(ScrimDriver.launch({ scrimPath: "   " })).rejects.toThrow(/non-empty scrimPath/);
    expect(control.spawns).toHaveLength(0);

    control.serveHandler = () => {};
    control.spawnError = new Error("spawn /missing ENOENT");
    await expect(ScrimDriver.launch({ scrimPath: "/missing" })).rejects.toThrow(/could not start/);
  });

  it("rejects commands that exceed the timeout", async () => {
    control.serveHandler = (request, child) => {
      if (request.cmd === "url") respond(child, request, "");
    };
    const driver = await ScrimDriver.launch({ scrimPath: "/fake/scrim", timeoutMs: 20 });
    try {
      await expect(driver.navigate("http://slow.test/")).rejects.toThrow(/timed out after 20 ms/);
    } finally {
      await driver.close();
    }
  });
});

describe("ScrimDriver actions", () => {
  it("sends navigate, scrollBy, and click through the scrim protocol", async () => {
    control.serveHandler = (request, child) => {
      if (request.cmd === "url") {
        respond(child, request, "http://fixture.test/");
        return;
      }
      if (request.cmd === "goto") {
        respond(child, request, { status: 200 });
        return;
      }
      if (request.cmd === "click") {
        expect(request.loc).toEqual({ css: "#js-btn" });
        respond(child, request, "");
        return;
      }
      if (request.cmd === "eval") {
        expect(String(request.js)).toContain("window.scrollBy(0, 250)");
        respond(child, request, "250");
        return;
      }
      respond(child, request, "");
    };
    const driver = await ScrimDriver.launch({ scrimPath: "/fake/scrim" });
    await driver.navigate("http://fixture.test/form");
    await driver.scrollBy(250);
    await driver.click("#js-btn");
    expect(await driver.currentUrl()).toBe("http://fixture.test/");
    await driver.close();

    const commands = control.serveRequests.map((entry) => entry.request.cmd);
    expect(commands).toContain("goto");
    expect(commands).toContain("eval");
    expect(commands).toContain("click");
    const goto = control.serveRequests.find((entry) => entry.request.cmd === "goto");
    expect(goto?.request.url).toBe("http://fixture.test/form");
  });

  it("surfaces scrim command failures", async () => {
    control.serveHandler = (request, child) => {
      if (request.cmd === "url") {
        respond(child, request, "");
        return;
      }
      if (request.cmd === "goto") {
        fail(child, request, "navigation blocked");
        return;
      }
      if (request.cmd === "click") {
        fail(child, request, "element missing");
        return;
      }
      respond(child, request, "");
    };
    const driver = await ScrimDriver.launch({ scrimPath: "/fake/scrim" });
    try {
      await expect(driver.navigate("http://fixture.test/bad")).rejects.toThrow(
        /navigation blocked/,
      );
    } finally {
      await driver.close();
    }
  });

  it("types with one page call per character, pacing, synthetic events, and credential refusal", async () => {
    const elements = new Map<string, FakeElement>([
      [
        "#q",
        {
          info: { tag: "input", type: "text", autocomplete: "off", label: "q" },
          value: "",
        },
      ],
      [
        "#field-a",
        {
          info: {
            tag: "input",
            type: "password",
            autocomplete: null,
            label: "masked-field",
          },
          value: "",
        },
      ],
      [
        "#cc",
        {
          info: {
            tag: "input",
            type: "text",
            autocomplete: "cc-number",
            label: "payment",
          },
          value: "",
        },
      ],
    ]);
    const charCalls: Array<{ at: number; js: string }> = [];
    control.serveHandler = pageHandler(elements, charCalls);
    const driver = await ScrimDriver.launch({ scrimPath: "/fake/scrim" });
    try {
      const started = performance.now();
      await driver.type("#q", "hello", 30);
      const elapsedMs = performance.now() - started;
      expect(charCalls).toHaveLength(5);
      expect(elapsedMs).toBeGreaterThanOrEqual(80);
      for (let index = 1; index < charCalls.length; index += 1) {
        const gap = (charCalls[index]?.at ?? 0) - (charCalls[index - 1]?.at ?? 0);
        expect(gap).toBeGreaterThanOrEqual(15);
      }
      for (const call of charCalls) {
        expect(call.js).toContain("dispatchEvent");
        expect(call.js).toContain("KeyboardEvent");
        expect(call.js).not.toContain("isTrusted");
        for (const eventName of ["keydown", "keypress", "keyup"]) {
          expect(call.js).toContain(`KeyboardEvent("${eventName}"`);
        }
        expect(call.js).toContain('InputEvent("input"');
      }

      const before = charCalls.length;
      for (const selector of ["#field-a", "#cc"]) {
        const error = await driver.type(selector, "secret", 1).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(CredentialTypingError);
        expect((error as CredentialTypingError).selector).toBe(selector);
      }
      expect(charCalls).toHaveLength(before);
      await expect(driver.type("#missing", "x", 1)).rejects.toThrow(/not found/);
      expect(charCalls).toHaveLength(before);
    } finally {
      await driver.close();
    }
  });
});

describe("ScrimDriver profile mode", () => {
  it("runs --session commands with the consent retry switch forced", async () => {
    control.execHandler = (_file, args) => {
      if (args[0] === "--version") return "scrim 0.3.1\n";
      if (args[0] === "--session") {
        const command = args[2];
        if (command === "eval") return "550\n";
        if (command === "goto" || command === "click" || command === "url") {
          return "http://fixture.test/\n";
        }
      }
      return new Error(`unexpected args: ${args.join(" ")}`);
    };
    const driver = await ScrimDriver.launch({
      scrimPath: "/fake/scrim",
      profileDir: "/tmp/scrim-profile",
      env: { SCRIM_NO_CONSENT_RETRY: "0" },
    });
    await driver.navigate("http://fixture.test/form");
    await driver.scrollBy(550);
    await driver.click("#js-btn");
    expect(await driver.currentUrl()).toBe("http://fixture.test/");
    await driver.close();

    expect(control.execs[0]?.args).toEqual(["--version"]);
    for (const call of control.execs) {
      expect(call.env.SCRIM_NO_CONSENT_RETRY).toBe("1");
    }
    const sessionCalls = control.execs.filter((call) => call.args[0] === "--session");
    expect(sessionCalls.map((call) => call.args.slice(0, 3))).toEqual([
      ["--session", "/tmp/scrim-profile", "goto"],
      ["--session", "/tmp/scrim-profile", "eval"],
      ["--session", "/tmp/scrim-profile", "click"],
      ["--session", "/tmp/scrim-profile", "url"],
    ]);
    expect(sessionCalls[0]?.args).toEqual([
      "--session",
      "/tmp/scrim-profile",
      "goto",
      "http://fixture.test/form",
    ]);
    expect(sessionCalls[1]?.args[3]).toContain("window.scrollBy(0, 550)");
    expect(sessionCalls[2]?.args[3]).toBe(JSON.stringify({ css: "#js-btn" }));
  });

  it("rejects a missing profile-mode binary", async () => {
    control.execHandler = () => new Error("ENOENT");
    await expect(
      ScrimDriver.launch({ scrimPath: "/missing", profileDir: "/tmp/scrim-profile" }),
    ).rejects.toThrow(/scrim --version failed: ENOENT/);
  });
});
