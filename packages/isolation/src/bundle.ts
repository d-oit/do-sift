/**
 * Module bundling for the isolated child (plan 125, R-04).
 *
 * ISO-02 measured that a repository TypeScript plugin cannot be imported
 * natively under `--permission`: the repo's NodeNext `.js` specifiers do not
 * resolve to `.ts` files under Node's type stripping, and `tsx` needs
 * package.json reads the permission model denies. So both the child entry and
 * the plugin module are bundled to one JavaScript file each, in the parent,
 * before launch. The child then imports nothing but its own bundle.
 */
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

export interface BundleInput {
  /** Module to bundle: `.ts` source or plain `.js`/`.mjs`. */
  source: string;
  /** Directory the bundle is written to; created if missing. */
  outDir: string;
  /** Base name of the output file (`<name>.mjs`). */
  name?: string;
}

export interface BundledModule {
  entryModule: string;
  dir: string;
}

/**
 * Locate the child entry next to this module: `child-main.ts` when running
 * from source (tests, tsx) and `child-main.js` when running from `dist`.
 */
export function resolveChildEntrySource(currentModuleUrl: string = import.meta.url): string {
  const here = fileURLToPath(currentModuleUrl);
  const candidate = join(dirname(here), `child-main${here.slice(here.lastIndexOf("."))}`);
  if (!existsSync(candidate)) {
    throw new Error(`cannot locate the isolation child entry next to ${here}`);
  }
  return candidate;
}

/**
 * Bundle one module (the child entry or a plugin) into a self-contained ESM
 * file. Node builtins stay external; the plugin's dependencies (contracts,
 * zod) are inlined so the child needs no `node_modules` read root.
 */
export async function bundleModule(input: BundleInput): Promise<BundledModule> {
  await mkdir(input.outDir, { recursive: true });
  const entryModule = join(input.outDir, `${input.name ?? "plugin"}.mjs`);
  await build({
    entryPoints: [input.source],
    outfile: entryModule,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    sourcemap: false,
    legalComments: "none",
    logLevel: "silent",
    absWorkingDir: dirname(input.source),
  });
  return { entryModule, dir: input.outDir };
}
