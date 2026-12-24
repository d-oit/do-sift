import { join } from "node:path";
import { IsolatedPluginHost, type IsolatedPluginInstance } from "../../src/host.js";
import type { IsolationLimits } from "../../src/sandbox.js";
import { fixtureManifest, type FixtureManifestInput } from "../helpers.js";
import { HOSTILE_FIXTURE_DIR } from "../helpers.js";

export interface HostileActivation {
  name: string;
  entry: string;
  file: string;
  invokeAllowlist: string[];
  config?: Record<string, unknown>;
  capabilities?: FixtureManifestInput["capabilities"];
  permissions?: FixtureManifestInput["permissions"];
}

export function hostileHost(limits: Partial<IsolationLimits> = {}): IsolatedPluginHost {
  return new IsolatedPluginHost({ logger: { info: () => {}, warn: () => {} }, limits });
}

export async function activateHostile(
  host: IsolatedPluginHost,
  input: HostileActivation,
  fixtureDir: string = HOSTILE_FIXTURE_DIR,
): Promise<IsolatedPluginInstance> {
  return host.activate(
    fixtureManifest({
      name: input.name,
      entry: input.entry,
      config: input.config ?? {},
      capabilities: input.capabilities ?? [],
      permissions: input.permissions ?? { networkHosts: [], secrets: [] },
    }),
    { modulePath: join(fixtureDir, input.file), invokeAllowlist: input.invokeAllowlist },
  );
}
