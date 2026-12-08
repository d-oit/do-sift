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
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function verifyReleaseAssets(tag: string, directory: string): Promise<void> {
  const expected = releaseAssetNames(tag);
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
  if (statSync(checksumPath).size > 4096)
    throw new Error("checksum manifest is unexpectedly large");
  const checksums = readFileSync(checksumPath, "utf8");
  const lines = checksums.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  if (lines.length !== payloads.length)
    throw new Error("checksum manifest has the wrong number of entries");

  const manifest = new Map<string, string>();
  for (const line of lines) {
    const match = /^([a-f0-9]{64})  ([A-Za-z0-9][A-Za-z0-9._-]*)$/u.exec(line);
    if (!match) throw new Error(`malformed checksum entry ${JSON.stringify(line)}`);
    const digest = match[1];
    const name = match[2];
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

  for (const name of payloads) {
    const expectedDigest = manifest.get(name);
    if (expectedDigest === undefined) throw new Error(`checksum missing for ${name}`);
    const actualDigest = await sha256(join(directory, name));
    if (actualDigest !== expectedDigest) throw new Error(`checksum mismatch for ${name}`);
  }
}

function parseOptions(argv: readonly string[]): Map<string, string> {
  if (argv[0] !== "check")
    throw new Error("usage: release-assets.ts check --tag vX.Y.Z --directory PATH");
  const options = new Map<string, string>();
  for (let index = 1; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (
      key === undefined ||
      !key.startsWith("--") ||
      value === undefined ||
      value.startsWith("--")
    ) {
      throw new Error("options must be --name value pairs");
    }
    if (options.has(key)) throw new Error(`option ${key} was repeated`);
    if (key !== "--tag" && key !== "--directory") throw new Error(`unknown option ${key}`);
    options.set(key, value);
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
    await verifyReleaseAssets(tag, directory);
    console.log("release-assets: PASS");
    return 0;
  } catch (error) {
    console.error(`release-assets: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const entry = process.argv[1];
if (entry !== undefined && ["release-assets.ts", "release-assets.js"].includes(basename(entry))) {
  void cli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
