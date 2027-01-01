/**
 * Real-binary ScrimDriver e2e (plan 138).
 *
 * Runs only when DO_SIFT_SCRIM_PATH points to a Linux x86_64 d-oit/scrim build
 * at or after PR #18. The binary is not downloaded or committed. Without it,
 * scrim-driver.test.ts covers the driver with a fake child-process transport.
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSiteAccessPolicy, type SiteAccessInstance } from "@do-sift/plugin-policy-siteaccess";
import { createBrowserHarness, type BrowserHarnessInstance } from "@do-sift/plugin-harness-browser";
import { CredentialTypingError, ScrimDriver } from "../src/index.js";

const scrimPath = (process.env.DO_SIFT_SCRIM_PATH ?? "").trim();
const supportedPlatform = process.platform === "linux" && process.arch === "x64";
const skipScrimE2e = scrimPath === "" || !supportedPlatform;

if (skipScrimE2e) {
  console.warn(
    "ScrimDriver real-binary e2e skipped: set DO_SIFT_SCRIM_PATH to a Linux x86_64 d-oit/scrim build with PR #18.",
  );
}

const FORM_HTML = `<!doctype html><html><body>
<form id="f" method="get" action="/search">
  <input id="q" name="q" autocomplete="off">
  <input id="field-a" type="password" name="masked-field">
  <input id="cc" name="payment" autocomplete="cc-number">
  <button id="submit" type="submit">Go</button>
  <button id="js-btn" type="button" onclick="document.getElementById('clicked').textContent='yes'">Mark</button>
  <div id="clicked">no</div>
  <div style="height:5000px">spacer</div>
</form>
<script>
window.__events = [];
const q = document.getElementById("q");
for (const type of ["keydown", "keypress", "input", "keyup"]) {
  q.addEventListener(type, (event) => window.__events.push({ type: event.type, key: event.key, value: q.value, isTrusted: event.isTrusted }));
}
</script></body></html>`;

let server: Server;
let base = "";

async function strictPolicy(): Promise<SiteAccessInstance> {
  const policy = createSiteAccessPolicy();
  await policy.activate({
    pluginName: "policy-siteaccess",
    config: {
      requireRegistry: true,
      sitePolicies: [
        {
          host: "127.0.0.1",
          robotsAccess: "allow",
          tosAutomated: "automated-ok",
          checkedAt: "2026-09-11",
        },
        {
          host: "robots-denied.test",
          robotsAccess: "deny",
          tosAutomated: "unspecified",
          checkedAt: "2026-09-11",
        },
      ],
    },
    events: { emit: () => {} },
  } as unknown as Parameters<SiteAccessInstance["activate"]>[0]);
  return policy;
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/form") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(FORM_HTML);
      return;
    }
    if (url.pathname === "/set-cookie") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "set-cookie": "sid=abc123; Path=/",
      });
      res.end("<!doctype html><p>cookie set</p>");
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no test server address");
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  const closable = server as unknown as { closeAllConnections?: () => void };
  if (typeof closable.closeAllConnections === "function") closable.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe.skipIf(skipScrimE2e)("ScrimDriver real-binary e2e", () => {
  it("runs through the harness and records the synthetic-typing limit", async () => {
    const driver = await ScrimDriver.launch({ scrimPath });
    const policy = await strictPolicy();
    const harness: BrowserHarnessInstance = createBrowserHarness({
      driver,
      sitePolicy: policy,
      sleep: async () => {},
    });
    try {
      await harness.activate({
        pluginName: "harness-browser",
        config: { actionDelayMs: 2, typeDelayMs: 25, scrollPauseMs: 2, scrollStepPx: 600 },
        events: { emit: () => {} },
      } as unknown as Parameters<BrowserHarnessInstance["activate"]>[0]);
      const log = await harness.run(
        {
          kind: "browser",
          ownerId: "owner-a",
          instruction: "scrim e2e",
          limits: { deadlineMs: 60_000, maxActions: 10 },
        },
        {
          actions: [
            { kind: "navigate", url: `${base}/form` },
            { kind: "type", selector: "#q", text: "hello" },
            { kind: "scroll", px: 250 },
            { kind: "scroll", px: 300 },
            { kind: "click", selector: "#js-btn" },
          ],
        },
      );
      expect(log.outcome).toBe("completed");
      expect(log.actions).toHaveLength(5);
      expect(log.actions.every((action) => action.allowed)).toBe(true);
      expect(await driver.evalJs("document.getElementById('q').value")).toBe("hello");
      expect(Number(await driver.evalJs("String(window.scrollY)"))).toBe(550);
      expect(await driver.evalJs("document.getElementById('clicked').textContent")).toBe("yes");

      const events = JSON.parse(await driver.evalJs("JSON.stringify(window.__events)")) as Array<{
        type: string;
        isTrusted: boolean;
      }>;
      const count = (type: string): number => events.filter((event) => event.type === type).length;
      expect(count("keydown")).toBe(5);
      expect(count("keypress")).toBe(5);
      expect(count("input")).toBe(5);
      expect(count("keyup")).toBe(5);
      expect(events.every((event) => event.isTrusted === false)).toBe(true);

      await expect(driver.type("#field-a", "secret", 1)).rejects.toBeInstanceOf(
        CredentialTypingError,
      );
      await expect(driver.type("#cc", "4111111111111111", 1)).rejects.toBeInstanceOf(
        CredentialTypingError,
      );
      expect(await driver.evalJs("document.getElementById('field-a').value")).toBe("");

      const before = await driver.currentUrl();
      for (const hostile of [
        "https://www.linkedin.com/lure",
        "https://robots-denied.test/x",
        "https://unregistered.test/x",
      ]) {
        const denied = await harness.run(
          {
            kind: "browser",
            ownerId: "owner-a",
            instruction: "deny enforcement",
            limits: { deadlineMs: 60_000, maxActions: 5 },
          },
          { actions: [{ kind: "navigate", url: hostile }] },
        );
        expect(denied.outcome, hostile).toBe("denied");
        expect(denied.actions[0]?.allowed, hostile).toBe(false);
      }
      expect(await driver.currentUrl()).toBe(before);
    } finally {
      await harness.deactivate();
    }
  }, 120_000);

  it("keeps profile state across launches in a scrim session directory", async () => {
    const profileDir = await mkdtemp(join(tmpdir(), "do-sift-scrim-profile-"));
    try {
      const first = await ScrimDriver.launch({ scrimPath, profileDir });
      try {
        await first.navigate(`${base}/set-cookie`);
        expect(await first.evalJs("document.cookie")).toContain("sid=abc123");
        await first.evalJs(
          "localStorage.setItem('scrim-check', 'persisted'); localStorage.getItem('scrim-check')",
        );
      } finally {
        await first.close();
      }
      const files = await readdir(profileDir);
      expect(files).toContain("state.json");
      expect(files).toContain("blobs");

      const second = await ScrimDriver.launch({ scrimPath, profileDir });
      try {
        await second.navigate(`${base}/form`);
        expect(await second.evalJs("document.cookie")).toContain("sid=abc123");
        expect(await second.evalJs("String(localStorage.getItem('scrim-check') ?? '')")).toBe(
          "persisted",
        );
      } finally {
        await second.close();
      }
    } finally {
      await rm(profileDir, { recursive: true, force: true });
    }
  }, 120_000);
});
