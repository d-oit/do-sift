import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseManifest,
  type Capability,
  type PluginKind,
  type PluginManifest,
} from "@do-sift/kernel";
import { IsolationError } from "../src/errors.js";

export const TEST_DIR = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DIR = join(TEST_DIR, "fixtures");
export const HOSTILE_FIXTURE_DIR = join(TEST_DIR, "hostile", "fixtures");
export const REPO_ROOT = join(TEST_DIR, "..", "..", "..");

export interface FixtureManifestInput {
  name: string;
  entry: string;
  kind?: PluginKind;
  config?: Record<string, unknown>;
  capabilities?: Capability[];
  permissions?: { networkHosts: string[]; secrets: string[] };
  description?: string;
}

/** A valid v1 manifest for a test fixture, with isolation-friendly defaults. */
export function fixtureManifest(input: FixtureManifestInput): PluginManifest {
  return parseManifest({
    name: input.name,
    version: "0.1.0",
    apiVersion: "1",
    kind: input.kind ?? "extractor",
    capabilities: input.capabilities ?? [],
    permissions: {
      networkHosts: input.permissions?.networkHosts ?? [],
      secrets: input.permissions?.secrets ?? [],
    },
    config: input.config ?? {},
    entry: input.entry,
    description: input.description ?? "isolation fixture plugin",
  });
}

/** Await a call that must fail and return the typed isolation error. */
export async function rejectionOf(call: Promise<unknown>): Promise<IsolationError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof IsolationError) return error;
    throw error;
  }
  throw new Error("expected the call to reject with an IsolationError");
}
