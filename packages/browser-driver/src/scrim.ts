/**
 * Opt-in ScrimDriver (plan 138, follow-up to plan 137).
 *
 * Scrim is a second implementation of the BrowserDriver seam. Playwright stays
 * the default. Callers select this driver only through launchBrowserDriver with
 * `{ driver: "scrim", ... }` or by calling ScrimDriver.launch directly.
 *
 * Required binary: a d-oit/scrim build at or after PR #18 (merge
 * 0049b4e6b08343b57c99f6c3d71aaf167af2c58c), which adds
 * SCRIM_NO_CONSENT_RETRY=1. The driver forces that value for both transports;
 * upstream v0.3.1 ignores it.
 *
 * Documented limits:
 * - type() dispatches synthetic DOM events (isTrusted=false), not native
 *   browser keystrokes. Sites that require trusted input may reject it.
 * - profileDir is a scrim --session directory (state.json, blobs/), not a
 *   Chromium/Playwright profile. It cannot reuse an existing Chromium login and
 *   has no interactive login screen. Profile mode starts one scrim process per
 *   action.
 *
 * The driver is policy-free by design (R-10). Use it only through
 * createBrowserHarness so site policy, guardrails, pacing, limits, and the
 * credential selector guard still apply.
 */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { BrowserDriver } from "@do-sift/plugin-harness-browser";
import { CredentialTypingError, credentialRefusalReason, type ElementInfo } from "./credentials.js";

export interface ScrimDriverOptions {
  /** Path to a d-oit/scrim binary at or after PR #18; never downloaded. */
  scrimPath: string;
  /** Scrim --session directory, not a Chromium/Playwright profile. Omit for fresh serve. */
  profileDir?: string | undefined;
  /** Create and use a temporary scrim --session directory, then remove it on close(). */
  tempProfile?: boolean | undefined;
  /** Remove the scrim --session directory during close(). Defaults to true for tempProfile. */
  cleanupSessionDir?: boolean | undefined;
  /** Extra child environment. SCRIM_NO_CONSENT_RETRY=1 is forced after this merge. */
  env?: Record<string, string | undefined> | undefined;
  timeoutMs?: number | undefined;
}

interface ScrimResponse {
  id?: number;
  ok?: boolean;
  result?: unknown;
  error?: string;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const CLOSE_GRACE_MS = 1_000;
const MAX_BUFFER = 8 * 1024 * 1024;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildScrimEnv(extra: Record<string, string | undefined> | undefined): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...extra,
    SCRIM_NO_CONSENT_RETRY: "1",
  };
}

function resultText(result: unknown): string {
  if (typeof result === "string") return result;
  return JSON.stringify(result) as string;
}

function scrimErrorDetail(result: string): string {
  const detail = result.slice("ERR:".length).trim();
  return detail === "" ? result : detail;
}

function throwOnScrimError(result: unknown, action: string): void {
  if (typeof result === "string" && result.startsWith("ERR:")) {
    throw new Error(`scrim ${action} failed: ${scrimErrorDetail(result)}`);
  }
}

function runScrimProcess(
  scrimPath: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      scrimPath,
      args,
      {
        env: options.env,
        timeout: options.timeoutMs,
        maxBuffer: MAX_BUFFER,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          reject(
            new Error(
              `scrim ${args[0] ?? "command"} failed: ${error.message}\n${String(stderr).trim()}`,
            ),
          );
          return;
        }
        resolve(String(stdout));
      },
    );
  });
}

class ServeProcess {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly exitPromise: Promise<void>;
  private readonly stderrLines: string[] = [];
  private nextId = 1;
  private closed = false;

  constructor(
    scrimPath: string,
    env: NodeJS.ProcessEnv,
    private readonly timeoutMs: number,
  ) {
    this.child = spawn(scrimPath, ["serve"], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.exitPromise = new Promise((resolve) => {
      this.child.once("exit", () => {
        resolve();
      });
      this.child.once("error", () => {
        resolve();
      });
    });
    this.child.stdin.on("error", () => undefined);
    const lines = createInterface({ input: this.child.stdout });
    lines.on("line", (line) => {
      this.onLine(line);
    });
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      if (this.stderrLines.length < 100) this.stderrLines.push(chunk.trim());
    });
    this.child.on("error", this.onChildError.bind(this));
    this.child.on("exit", (code, signal) => {
      const stderr = this.stderrLines.filter(Boolean).join("\n");
      const suffix = stderr === "" ? "" : `\n${stderr}`;
      this.fail(
        new Error(`scrim serve exited (code=${String(code)}, signal=${String(signal)})${suffix}`),
      );
    });
  }

  request(request: Record<string, unknown>): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("scrim serve is closed"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`scrim command timed out after ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child.stdin.write(`${JSON.stringify({ id, ...request })}\n`);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    try {
      this.child.stdin.write(`${JSON.stringify({ cmd: "quit" })}\n`);
    } catch {
      // The process may already be gone.
    }
    await this.waitForExit(CLOSE_GRACE_MS);
    this.child.kill("SIGKILL");
    await this.waitForExit(CLOSE_GRACE_MS);
  }

  private onLine(line: string): void {
    if (line.trim() === "") return;
    let response: ScrimResponse;
    try {
      response = JSON.parse(line) as ScrimResponse;
    } catch {
      return;
    }
    if (typeof response.id !== "number") return;
    const entry = this.pending.get(response.id);
    if (entry === undefined) return;
    this.pending.delete(response.id);
    clearTimeout(entry.timer);
    if (response.ok === true) {
      entry.resolve(response.result);
    } else {
      entry.reject(new Error(`scrim ${response.id}: ${response.error ?? "unknown error"}`));
    }
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  private onChildError(error: Error): void {
    this.fail(new Error(`scrim serve could not start: ${error.message}`));
  }

  private waitForExit(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      void this.exitPromise.then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

export class ScrimDriver implements BrowserDriver {
  private constructor(
    private readonly scrimPath: string,
    private readonly env: NodeJS.ProcessEnv,
    private readonly timeoutMs: number,
    private readonly serve: ServeProcess | undefined,
    private readonly profileDir: string | undefined,
    private readonly cleanupSessionDir: boolean,
  ) {}

  static async launch(options: ScrimDriverOptions): Promise<ScrimDriver> {
    if (options.scrimPath.trim() === "") {
      throw new Error("ScrimDriver requires a non-empty scrimPath");
    }
    const env = buildScrimEnv(options.env);
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const tempProfile = options.tempProfile === true;
    let profileDir = options.profileDir;
    if (tempProfile) {
      profileDir = await mkdtemp(join(tmpdir(), "do-sift-scrim-profile-"));
    }
    const cleanupSessionDir =
      options.cleanupSessionDir === undefined ? tempProfile : options.cleanupSessionDir === true;

    if (profileDir !== undefined) {
      try {
        await runScrimProcess(options.scrimPath, ["--version"], { env, timeoutMs });
      } catch (error) {
        if (tempProfile && profileDir !== undefined) {
          await rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
        }
        throw error;
      }
      return new ScrimDriver(
        options.scrimPath,
        env,
        timeoutMs,
        undefined,
        profileDir,
        cleanupSessionDir,
      );
    }
    const serve = new ServeProcess(options.scrimPath, env, timeoutMs);
    try {
      await serve.request({ cmd: "url" });
    } catch (error) {
      await serve.close();
      if (tempProfile && profileDir !== undefined) {
        await rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
      }
      throw error;
    }
    return new ScrimDriver(options.scrimPath, env, timeoutMs, serve, undefined, cleanupSessionDir);
  }

  async evalJs(js: string): Promise<string> {
    const result = await this.command({ cmd: "eval", js });
    const text = resultText(result);
    if (text.startsWith("ERR:")) {
      throw new Error(`scrim eval failed: ${scrimErrorDetail(text)}`);
    }
    return text;
  }

  async currentUrl(): Promise<string> {
    return resultText(await this.command({ cmd: "url" }));
  }

  async navigate(url: string): Promise<void> {
    const result = await this.command({ cmd: "goto", url });
    throwOnScrimError(result, "goto");
  }

  async scrollBy(px: number): Promise<void> {
    const delta = Number(px);
    if (!Number.isFinite(delta)) {
      throw new Error(`scrim scrollBy needs a finite pixel value, got ${String(px)}`);
    }
    await this.evalJs(`window.scrollBy(0, ${delta}); String(window.scrollY ?? 0)`);
  }

  async click(selector: string): Promise<void> {
    const result = await this.command({ cmd: "click", loc: { css: selector } });
    throwOnScrimError(result, "click");
  }

  async type(selector: string, text: string, perKeystrokeMs: number): Promise<void> {
    const selectorJson = JSON.stringify(selector);
    const infoText = await this.evalJs(`(() => {
      const el = document.querySelector(${selectorJson});
      if (!el) return "ERR:not found: " + ${selectorJson};
      const label = (el.getAttribute("aria-label") ?? el.getAttribute("placeholder") ?? el.getAttribute("name") ?? el.getAttribute("id") ?? "").toLowerCase();
      return JSON.stringify({ tag: String(el.tagName).toLowerCase(), type: el.type ?? null, autocomplete: el.getAttribute("autocomplete"), label });
    })()`);
    let info: ElementInfo;
    try {
      info = JSON.parse(infoText) as ElementInfo;
    } catch {
      throw new Error(`scrim type: could not inspect element ${selector}`);
    }
    const reason = credentialRefusalReason(info, selector);
    if (reason !== undefined) throw new CredentialTypingError(selector, reason);
    if (text.length === 0) return;

    const initial = await this.evalJs(`(() => {
      const el = document.querySelector(${selectorJson});
      if (!el) return "ERR:not found";
      return String(el.value ?? el.textContent ?? "");
    })()`);
    const delayMs = Math.max(0, Number(perKeystrokeMs) || 0);
    for (let i = 0; i < text.length; i += 1) {
      const character = text.charAt(i);
      const desired = initial + text.slice(0, i + 1);
      const js = `(() => {
        const el = document.querySelector(${selectorJson});
        if (!el) throw new Error("not found");
        el.focus();
        const key = ${JSON.stringify(character)};
        const code = "Key" + key.toUpperCase();
        const codeNumber = key.toUpperCase().charCodeAt(0);
        const init = { key, code, keyCode: codeNumber, which: codeNumber, bubbles: true, cancelable: true, composed: true };
        el.dispatchEvent(new KeyboardEvent("keydown", init));
        el.dispatchEvent(new KeyboardEvent("keypress", Object.assign({}, init, { charCode: codeNumber })));
        const tag = String(el.tagName).toUpperCase();
        if (tag === "INPUT" || tag === "TEXTAREA") {
          const proto = tag === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${JSON.stringify(desired)});
        } else if (el.isContentEditable) {
          el.textContent = ${JSON.stringify(desired)};
        } else {
          throw new Error("not fillable");
        }
        el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: key }));
        el.dispatchEvent(new KeyboardEvent("keyup", init));
        return String(el.value ?? el.textContent ?? "");
      })()`;
      await this.evalJs(js);
      if (i < text.length - 1) await sleep(delayMs);
    }
  }

  async close(): Promise<void> {
    let closeError: unknown;
    try {
      await this.serve?.close();
    } catch (error) {
      closeError = error;
    }
    if (this.cleanupSessionDir && this.profileDir !== undefined) {
      try {
        await rm(this.profileDir, { recursive: true, force: true });
      } catch (error) {
        if (closeError === undefined) {
          throw new Error(
            `scrim session cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
    if (closeError !== undefined) {
      throw closeError instanceof Error ? closeError : new Error(String(closeError));
    }
  }

  private async command(request: Record<string, unknown>): Promise<unknown> {
    if (this.serve !== undefined) return this.serve.request(request);
    if (this.profileDir === undefined) throw new Error("scrim driver has no transport");
    const cmd = String(request.cmd ?? "");
    let args: string[];
    if (cmd === "goto") {
      args = ["goto", String(request.url ?? "")];
    } else if (cmd === "eval") {
      args = ["eval", String(request.js ?? "")];
    } else if (cmd === "url") {
      args = ["url"];
    } else if (cmd === "click") {
      args = ["click", JSON.stringify(request.loc ?? { css: "" })];
    } else {
      throw new Error(`unsupported session-mode scrim command: ${cmd}`);
    }
    const stdout = await runScrimProcess(this.scrimPath, ["--session", this.profileDir, ...args], {
      env: this.env,
      timeoutMs: this.timeoutMs,
    });
    return stdout.replace(/\r?\n$/u, "");
  }
}
