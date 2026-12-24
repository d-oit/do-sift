import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createFixtureSearch,
  type FixtureSearchInstance,
} from "../../plugins/plugin-search-fixture/src/index.js";
import { IsolatedPluginHost, type IsolatedPluginInstance } from "../src/host.js";
import { fixtureManifest, rejectionOf, REPO_ROOT } from "./helpers.js";

const PLUGIN_DIR = join(REPO_ROOT, "packages", "plugins", "plugin-search-fixture");

const FIXTURES = [
  {
    url: "https://docs.test/libsql/fts",
    title: "FTS5 full-text search in libSQL",
    snippet: "libSQL supports FTS5 virtual tables for full-text search over stored documents.",
  },
  {
    url: "https://docs.test/turso/pricing",
    title: "Turso pricing and free tier",
    snippet: "The free tier includes 5 GB storage and row-read quotas per month.",
  },
  {
    url: "https://blog.test/retrieval",
    title: "Hybrid retrieval baseline",
    snippet: "A hybrid retrieval baseline combines FTS5 keyword scoring with embeddings later.",
  },
];

const TERMS = { termsAcceptedAt: "2026-09-09", sourcesEntry: "Search providers (fixtures)" };
const CONFIG = { ...TERMS, fixtures: FIXTURES };
const QUERY = { text: "fts5 full-text search", ownerId: "owner-1" };
const LIMITS = { maxHits: 6, timeoutMs: 10_000 };

async function inProcessProvider(): Promise<FixtureSearchInstance> {
  const provider = createFixtureSearch();
  await provider.activate({
    pluginName: "search-fixture",
    config: CONFIG,
    events: { emit: () => {} },
  } as unknown as Parameters<FixtureSearchInstance["activate"]>[0]);
  return provider;
}

describe("first-party equivalence: plugin-search-fixture through the isolated host", () => {
  let host: IsolatedPluginHost | undefined;
  let instance: IsolatedPluginInstance | undefined;

  afterEach(async () => {
    if (host !== undefined) await host.close();
    await instance?.dispose();
    host = undefined;
    instance = undefined;
  });

  it("returns deep-equal hits and keeps activation/deactivation parity", async () => {
    const provider = await inProcessProvider();
    const expected = await provider.search(QUERY, LIMITS);
    const expectedUnrelated = await provider.search(
      { text: "quantum pickle astrology", ownerId: "owner-1" },
      LIMITS,
    );

    const events: string[] = [];
    host = new IsolatedPluginHost({
      logger: { info: () => {}, warn: () => {} },
      events: { emit: (type) => events.push(type) },
    });
    // No invokeAllowlist override: the per-kind default (`search`) must reach the real method.
    instance = await host.activate(
      fixtureManifest({
        name: "search-fixture",
        entry: "createFixtureSearch",
        kind: "search",
        config: CONFIG,
      }),
      { modulePath: join(PLUGIN_DIR, "src", "index.ts") },
    );

    const actual = await instance.invoke<unknown>("search", [QUERY, LIMITS]);
    expect(actual).toEqual(expected);
    await expect(
      instance.invoke("search", [{ text: "quantum pickle astrology", ownerId: "owner-1" }, LIMITS]),
    ).resolves.toEqual(expectedUnrelated);

    // Activation emitted the same event the in-process provider emits; the
    // terms gate was evaluated inside the child from the shipped config.
    expect(events).toContain("search-fixture.activated");

    await instance.deactivate();
    const afterDeactivate = await rejectionOf(instance.invoke("search", [QUERY, LIMITS]));
    expect(afterDeactivate.message).toMatch(/not active|deactivated/u);

    // Parity: the in-process provider refuses a search after deactivation too.
    await provider.deactivate();
    await expect(provider.search(QUERY, LIMITS)).rejects.toThrow(/not activated/u);
  });
});
