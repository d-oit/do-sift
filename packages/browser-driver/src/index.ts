/**
 * Browser drivers behind the harness's BrowserDriver seam (BRW-04, plan 005,
 * ADR 0005; plan 138).
 *
 * Playwright is the default driver: chromium, headless by default, optionally
 * over a USER-supplied profile directory (launchPersistentContext — BRW-03
 * profile sessions; the user logged in themselves, automation never does).
 *
 * ScrimDriver is an explicit opt-in behind the same seam. It requires a
 * d-oit/scrim build at or after PR #18, uses synthetic DOM events for typing
 * (isTrusted=false), and treats profileDir as a scrim --session directory, not
 * a Chromium/Playwright profile. See scrim.ts for the full limits.
 *
 * Both drivers are policy-free by design (R-10): run them through
 * createBrowserHarness so site policy, guardrails, pacing, limits, and the
 * credential selector guard apply.
 *
 * DOM-level credential refusal (the durable defense noted in BRW-03): before
 * typing, the driver inspects the REAL element — `input[type=password]`,
 * credential `autocomplete` hints, or credential-shaped name/id/label — and
 * refuses. This catches sites whose selectors hide what the field is.
 */
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright";
import type { BrowserDriver } from "@do-sift/plugin-harness-browser";
import { CredentialTypingError, credentialRefusalReason } from "./credentials.js";
import { ScrimDriver, type ScrimDriverOptions } from "./scrim.js";

export { CredentialTypingError, ScrimDriver };
export type { ScrimDriverOptions };

export interface PlaywrightDriverOptions {
  /** User-supplied logged-in profile directory (BRW-03); omit = fresh session. */
  profileDir?: string | undefined;
  headless?: boolean | undefined;
}

export interface PlaywrightDriverHandle {
  driver: PlaywrightDriver;
  close(): Promise<void>;
}

export interface PlaywrightBrowserDriverChoice {
  driver?: "playwright" | undefined;
  playwright?: PlaywrightDriverOptions | undefined;
}

export interface ScrimBrowserDriverChoice {
  driver: "scrim";
  scrim: ScrimDriverOptions;
}

export type BrowserDriverLaunchOptions = PlaywrightBrowserDriverChoice | ScrimBrowserDriverChoice;

/**
 * Select a browser driver. A missing driver choice launches Playwright.
 * Scrim launches only on an explicit `{ driver: "scrim", scrim: ... }`.
 * There is no binary auto-detection and no fallback from scrim to Playwright.
 */
export async function launchBrowserDriver(
  options: BrowserDriverLaunchOptions = {},
): Promise<BrowserDriver> {
  const requested = (options as { driver?: unknown }).driver;
  if (requested === "scrim") {
    if (!("scrim" in options)) throw new Error('scrim driver requires a "scrim" options object');
    return ScrimDriver.launch(options.scrim);
  }
  if (requested !== undefined && requested !== "playwright") {
    throw new Error(`unknown browser driver: ${String(requested)}`);
  }
  return PlaywrightDriver.launch((options as PlaywrightBrowserDriverChoice).playwright);
}

export class PlaywrightDriver implements BrowserDriver {
  private constructor(
    private readonly context: BrowserContext,
    private readonly page: Page,
    private readonly browser: Browser | undefined,
  ) {}

  static async launch(options: PlaywrightDriverOptions = {}): Promise<PlaywrightDriver> {
    const headless = options.headless ?? true;
    let context: BrowserContext;
    let browser: Browser | undefined;
    if (options.profileDir !== undefined) {
      context = await chromium.launchPersistentContext(options.profileDir, { headless });
    } else {
      browser = await chromium.launch({ headless });
      context = await browser.newContext();
    }
    const page = context.pages()[0] ?? (await context.newPage());
    return new PlaywrightDriver(context, page, browser);
  }

  /** The live page — for e2e assertions only; action flows go through the harness. */
  currentUrl(): string {
    return this.page.url();
  }

  async navigate(url: string): Promise<void> {
    await this.page.goto(url, { waitUntil: "load" });
  }

  async scrollBy(px: number): Promise<void> {
    await this.page.mouse.wheel(0, px);
  }

  async type(selector: string, text: string, perKeystrokeMs: number): Promise<void> {
    const locator = this.page.locator(selector).first();
    const reason = await this.credentialRefusalReason(locator, selector);
    if (reason !== undefined) throw new CredentialTypingError(selector, reason);
    await locator.pressSequentially(text, { delay: perKeystrokeMs });
  }

  async click(selector: string): Promise<void> {
    await this.page.locator(selector).first().click();
  }

  /** Inspect the REAL element (BRW-03's durable defense): DOM type beats selectors. */
  private async credentialRefusalReason(
    locator: Locator,
    selector: string,
  ): Promise<string | undefined> {
    const info = await locator
      .evaluate((el) => {
        // structural shape — no DOM lib needed; attributes only, never page JS
        const input = el as {
          tagName: string;
          type?: string | null;
          autocomplete?: string | null;
          getAttribute(name: string): string | null;
        };
        const label = (
          el.getAttribute("aria-label") ??
          el.getAttribute("placeholder") ??
          el.getAttribute("name") ??
          el.getAttribute("id") ??
          ""
        ).toLowerCase();
        return {
          tag: input.tagName.toLowerCase(),
          type: input.type ?? undefined,
          autocomplete: input.autocomplete ?? undefined,
          label,
        };
      })
      .catch(() => undefined);
    if (info === undefined) return undefined; // element not present: typing will fail on its own
    return credentialRefusalReason(info, selector);
  }

  async close(): Promise<void> {
    await this.context.close();
    await this.browser?.close();
  }
}
