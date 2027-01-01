import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CredentialTypingError as SharedCredentialTypingError } from "../src/credentials.js";
import {
  CredentialTypingError,
  launchBrowserDriver,
  PlaywrightDriver,
  ScrimDriver,
} from "../src/index.js";

const playwrightControl = vi.hoisted(() => ({
  launch: vi.fn(),
  launchPersistentContext: vi.fn(),
}));

vi.mock("playwright", () => ({
  chromium: {
    launch: playwrightControl.launch,
    launchPersistentContext: playwrightControl.launchPersistentContext,
  },
}));

const page = { url: () => "about:blank" };
const context = {
  pages: () => [page],
  newPage: async () => page,
  close: async () => undefined,
};
const browser = {
  newContext: async () => context,
  close: async () => undefined,
};

beforeEach(() => {
  playwrightControl.launch.mockReset().mockResolvedValue(browser);
  playwrightControl.launchPersistentContext.mockReset().mockResolvedValue(context);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("launchBrowserDriver", () => {
  it("keeps Playwright as the default and for an explicit Playwright choice", async () => {
    const defaultDriver = await launchBrowserDriver();
    expect(defaultDriver).toBeInstanceOf(PlaywrightDriver);
    expect(playwrightControl.launch).toHaveBeenCalledWith({ headless: true });
    await defaultDriver.close();

    playwrightControl.launch.mockClear();
    const explicitDriver = await launchBrowserDriver({ driver: "playwright" });
    expect(explicitDriver).toBeInstanceOf(PlaywrightDriver);
    expect(playwrightControl.launch).toHaveBeenCalledTimes(1);
    await explicitDriver.close();
  });

  it("launches ScrimDriver only on an explicit scrim choice", async () => {
    const fakeDriver = { close: async () => undefined } as unknown as ScrimDriver;
    const launchScrim = vi.spyOn(ScrimDriver, "launch").mockResolvedValue(fakeDriver);
    const driver = await launchBrowserDriver({
      driver: "scrim",
      scrim: { scrimPath: "/opt/scrim/bin/scrim" },
    });
    expect(launchScrim).toHaveBeenCalledWith({ scrimPath: "/opt/scrim/bin/scrim" });
    expect(driver).toBe(fakeDriver);
    expect(playwrightControl.launch).not.toHaveBeenCalled();
  });

  it("does not fall back to Playwright for a bad scrim choice", async () => {
    await expect(
      launchBrowserDriver({ driver: "scrim", scrim: { scrimPath: "" } }),
    ).rejects.toThrow(/non-empty scrimPath/);
    expect(playwrightControl.launch).not.toHaveBeenCalled();

    const unknown = { driver: "other" } as unknown as Parameters<typeof launchBrowserDriver>[0];
    await expect(launchBrowserDriver(unknown)).rejects.toThrow(/unknown browser driver: other/);
    expect(playwrightControl.launch).not.toHaveBeenCalled();
  });

  it("exports one shared CredentialTypingError class", () => {
    expect(CredentialTypingError).toBe(SharedCredentialTypingError);
    expect(new CredentialTypingError("#pw", "test")).toBeInstanceOf(SharedCredentialTypingError);
  });
});
