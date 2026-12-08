import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { expectedAssets } from "../release-identity.js";
import { releaseAssetNames, verifyReleaseAssets } from "../release-assets.js";

const TAG = "v0.2.0";
const roots: string[] = [];

function assetDirectory(): string {
  const root = mkdtempSync(join(tmpdir(), "do-sift-release-assets-"));
  roots.push(root);
  const directory = join(root, "assets");
  mkdirSync(directory);
  const payloads = [...releaseAssetNames(TAG)].filter((name) => name !== "sha256sums.txt");
  const entries: string[] = [];
  for (const [index, name] of payloads.entries()) {
    const content = `fixture asset ${index}\n`;
    writeFileSync(join(directory, name), content);
    const digest = createHash("sha256").update(content).digest("hex");
    entries.push(`${digest}  ${name}`);
  }
  writeFileSync(join(directory, "sha256sums.txt"), `${entries.join("\n")}\n`);
  return directory;
}
async function expectVerificationFailure(directory: string, message: string): Promise<void> {
  const error = await verifyReleaseAssets(TAG, directory);
  expect(error).toBeInstanceOf(Error);
  expect(error?.message).toContain(message);
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("published release asset verification", () => {
  it("keeps the release identity and download asset-name contracts aligned", async () => {
    expect([...releaseAssetNames(TAG)].sort()).toEqual([...expectedAssets(TAG)].sort());
    await expect(verifyReleaseAssets(TAG, assetDirectory())).resolves.toBeUndefined();
  });

  it("reports corrupted payload bytes when names and manifest shape still match", async () => {
    const directory = assetDirectory();
    const payload = readdirSync(directory).find((name) => name !== "sha256sums.txt");
    if (payload === undefined) throw new Error("fixture payload missing");
    writeFileSync(join(directory, payload), "corrupt\n");
    await expectVerificationFailure(directory, "checksum mismatch");
  });

  it("reports path-bearing checksum entries and unexpected assets", async () => {
    const directory = assetDirectory();
    const safePayload = [...releaseAssetNames(TAG)].find((name) => name !== "sha256sums.txt");
    if (safePayload === undefined) throw new Error("fixture payload missing");
    writeFileSync(
      join(directory, "sha256sums.txt"),
      `${"a".repeat(64)}  ../../outside\n${"a".repeat(64)}  ${safePayload}\n`,
    );
    await expectVerificationFailure(directory, "malformed checksum entry");

    writeFileSync(join(directory, "extra.txt"), "unlisted\n");
    await expectVerificationFailure(directory, "asset directory differs");
  });
  it("reports oversized checksum manifests", async () => {
    const directory = assetDirectory();
    writeFileSync(join(directory, "sha256sums.txt"), "x".repeat(4097));
    await expectVerificationFailure(directory, "unexpectedly large");
  });
});
