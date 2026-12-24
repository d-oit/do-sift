/**
 * Module bundling for the isolated child (plan 125, R-04).
 *
 * ISO-02 measured that a repository TypeScript plugin cannot be imported
 * natively under `--permission`: the repo's NodeNext `.js` specifiers do not
 * resolve to `.ts` files under Node's type stripping, and `tsx` needs
 * package.json reads the permission model denies. So the child entry and the
 * plugin module are bundled into one JavaScript file in the parent, before
 * launch. The generated wrapper reaches the plugin factory through a static
 * import, so the child never calls a dynamic `import()` with a path from the
 * wire and imports nothing outside its own bundle.
 */
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

export interface BundleChildInput {
  /** Plugin entry module: `.ts` source or plain `.js`/`.mjs`. */
  pluginSource: string;
  /** Export name of the plugin factory in `pluginSource` (the manifest `entry`). */
  entryExport: string;
  /** Existing directory the combined bundle is written to; created by the caller. */
  outDir: string;
  /** Base name of the output file (`<name>.mjs`). */
  name?: string;
}

export interface BundledModule {
  entryModule: string;
  dir: string;
}

/** A manifest `entry` must be usable as a JavaScript identifier and export name. */
const ENTRY_EXPORT_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

/**
 * Locate the child entry next to this module: `child-main.ts` when running
 * from source (tests, tsx) and `child-main.js` when running from `dist`.
 */
export function resolveChildEntrySource(currentModuleUrl: string = import.meta.url): string {
  const here = fileURLToPath(currentModuleUrl);
  const dot = here.lastIndexOf(".");
  const extension = dot === -1 ? "" : here.slice(dot);
  if (extension !== ".ts" && extension !== ".js" && extension !== ".mjs") {
    throw new Error(`cannot locate the isolation child entry next to ${here}`);
  }
  return join(dirname(here), `child-main${extension}`);
}

/** Import specifier for `target` as seen from the directory `fromDir`. */
function importSpecifier(fromDir: string, target: string): string {
  const rel = relative(fromDir, target);
  if (isAbsolute(rel)) return rel.split(sep).join("/");
  const posix = rel.split(sep).join("/");
  return posix.startsWith(".") ? posix : `./${posix}`;
}

/** Generated entry: static imports of the child host and the plugin factory, nothing dynamic. */
function wrapperSource(input: BundleChildInput, sourceDir: string): string {
  const pluginSpecifier = `./${basename(input.pluginSource)}`;
  const childSpecifier = importSpecifier(sourceDir, resolveChildEntrySource());
  return [
    `import { runChild } from ${JSON.stringify(childSpecifier)};`,
    `import { ${input.entryExport} as pluginFactory } from ${JSON.stringify(pluginSpecifier)};`,
    "runChild(pluginFactory);",
    "",
  ].join("\n");
}

/** Bundle the child host and one plugin module into a single self-contained ESM file. */
export async function bundleChildWithPlugin(input: BundleChildInput): Promise<BundledModule> {
  if (!ENTRY_EXPORT_PATTERN.test(input.entryExport)) {
    throw new Error(`plugin entry "${input.entryExport}" is not a valid export name`);
  }
  const sourceDir = dirname(input.pluginSource);
  const entryModule = join(input.outDir, `${input.name ?? "child"}.mjs`);
  await build({
    stdin: {
      contents: wrapperSource(input, sourceDir),
      resolveDir: sourceDir,
      sourcefile: "isolation-entry.ts",
      loader: "ts",
    },
    outfile: entryModule,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    sourcemap: false,
    legalComments: "none",
    logLevel: "silent",
  });
  return { entryModule, dir: input.outDir };
}
