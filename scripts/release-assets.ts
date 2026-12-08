import { createHash } from "node:crypto";
import { createReadStream, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";

const TAG_PATTERN = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const CHECKSUMS_FILE = "sha256sums.txt";

export function releaseAssetNames(tag: string): ReadonlySet<string> {
  if (!TAG_PATTERN.test(tag))
    throw new Error(`tag ${JSON.stringify(tag)} is not vMAJOR.MINOR.PATCH`);
  const version = tag.slice(1);
  return new Set([`do-sift-${tag}-src.tar.gz`, `sbom-cdx-${version}.json`, CHECKSUMS_FILE]);
}

async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- asset names are allowlisted; only the explicit local base directory varies
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function verifyChecksums(
  payloads: readonly string[],
  manifest: ReadonlyMap<string, string>,
  directory: string,
): Promise<Error | undefined> {
  for (const name of payloads) {
    const expectedDigest = manifest.get(name);
    if (expectedDigest === undefined) return new Error(`checksum missing for ${name}`);

    let actualDigest: string;
    try {
      actualDigest = await sha256(join(directory, name));
    } catch (error: unknown) {
      return new Error(
        `cannot hash ${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (actualDigest !== expectedDigest) return new Error(`checksum mismatch for ${name}`);
  }
  return undefined;
}
export async function verifyReleaseAssets(
  tag: string,
  directory: string,
): Promise<Error | undefined> {
  try {
    const expected = releaseAssetNames(tag);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- this checker reads the caller-selected local asset directory by design
    const entries = readdirSync(directory, { withFileTypes: true });
    const actual = new Set(entries.map((entry) => entry.name));
    if (
      actual.size !== entries.length ||
      actual.size !== expected.size ||
      [...expected].some((name) => !actual.has(name))
    ) {
      throw new Error(
        `asset directory differs from the expected set: ${[...actual].sort().join(", ")}`,
      );
    }
    if (entries.some((entry) => !entry.isFile())) {
      throw new Error("asset directory contains a non-file entry");
    }

    const payloads = [...expected].filter((name) => name !== CHECKSUMS_FILE).sort();
    const checksumPath = join(directory, CHECKSUMS_FILE);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- checksum filename is fixed; only the explicit local base directory varies
    if (statSync(checksumPath).size > 4096)
      throw new Error("checksum manifest is unexpectedly large");
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- checksum filename is fixed; only the explicit local base directory varies
    const checksums = readFileSync(checksumPath, "utf8");
    const lines = checksums.split(/\r?\n/u);
    if (lines.at(-1) === "") lines.pop();
    if (lines.length !== payloads.length)
      throw new Error("checksum manifest has the wrong number of entries");

    const manifest = new Map<string, string>();
    for (const line of lines) {
      const match = /^(?<digest>[a-f0-9]{64})  (?<name>[A-Za-z0-9][A-Za-z0-9._-]*)$/u.exec(line);
      if (!match) throw new Error(`malformed checksum entry ${JSON.stringify(line)}`);
      const digest = match.groups?.digest;
      const name = match.groups?.name;
      if (
        digest === undefined ||
        name === undefined ||
        !payloads.includes(name) ||
        manifest.has(name)
      ) {
        throw new Error(`unexpected or duplicate checksum entry ${JSON.stringify(name)}`);
      }
      manifest.set(name, digest);
    }

    return await verifyChecksums(payloads, manifest, directory);
  } catch (error: unknown) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

function nextOption(pending: readonly (string | undefined)[]): {
  key: string;
  value: string;
  tail: readonly (string | undefined)[];
} {
  const [key, value, ...tail] = pending;
  if (key === undefined || !key.startsWith("--") || value === undefined || value.startsWith("--")) {
    throw new Error("options must be --name value pairs");
  }
  return { key, value, tail };
}

function parseOptions(argv: readonly string[]): Map<string, string> {
  if (argv[0] !== "check")
    throw new Error("usage: release-assets.ts check --tag vX.Y.Z --directory PATH");
  const options = new Map<string, string>();
  let pending: readonly (string | undefined)[] = argv.slice(1);
  while (pending.length > 0) {
    const { key, value, tail } = nextOption(pending);
    if (options.has(key)) throw new Error(`option ${key} was repeated`);
    if (key !== "--tag" && key !== "--directory") throw new Error(`unknown option ${key}`);
    options.set(key, value);
    pending = tail;
  }
  return options;
}

async function cli(argv: readonly string[]): Promise<number> {
  try {
    const options = parseOptions(argv);
    const tag = options.get("--tag");
    const directory = options.get("--directory");
    if (tag === undefined || directory === undefined)
      throw new Error("--tag and --directory are required");
    const verificationError = await verifyReleaseAssets(tag, directory);
    if (verificationError !== undefined) {
      console.error(`release-assets: ${verificationError.message}`);
      return 1;
    }
    console.log("release-assets: PASS");
    return 0;
  } catch (error) {
    console.error(`release-assets: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const entry = process.argv.at(1);
if (entry !== undefined && ["release-assets.ts", "release-assets.js"].includes(basename(entry))) {
  void cli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
