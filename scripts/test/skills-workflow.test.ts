import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const CI = readFileSync(join(process.cwd(), ".github/workflows/ci.yml"), "utf8");

function jobBlock(source: string, name: string): string {
  const lines = source.split(/\r?\n/u);
  const start = lines.findIndex((line) => line === `  ${name}:`);
  if (start < 0) throw new Error(`missing workflow job ${name}`);
  const next = lines.findIndex(
    (line, index) => index > start && /^  [A-Za-z0-9_-]+:\s*$/u.test(line),
  );
  return lines.slice(start, next < 0 ? undefined : next).join("\n");
}

describe("CI skill checks with the upstream do-harness CLI (plan 122)", () => {
  const check = jobBlock(CI, "check");

  it("reads the attestation store only for the verified release download", () => {
    expect(check).toContain("attestations: read");
    expect(check).toContain("contents: read");
  });

  it("installs a pinned do-harness release after checksum and attestation checks", () => {
    expect(check).toContain('DO_HARNESS_VERSION: "0.12.0"');
    expect(check).toContain("gh release download");
    expect(check).toContain("--repo d-o-hub/do-harness");
    expect(check).toContain("sha256sum -c -");
    expect(check).toContain("gh attestation verify");
    expect(check).toContain("do-harness-v${version}-x86_64-unknown-linux-musl.tar.gz");
  });

  it("runs guide lint and a deterministic skill discovery assertion", () => {
    expect(check).toContain("do-harness lint");
    expect(check).toContain("do-harness skills suggest");
    expect(check).toContain('--query "assemble and validate a release candidate"');
    expect(check).toContain("--format json");
    expect(check).toContain("jq -e '.candidates[0].name == \"prepare-release\"'");
  });

  it("runs the skill checks before the canonical verification gate", () => {
    const install = CI.indexOf("install do-harness (verified upstream release)");
    const discover = CI.indexOf("skill lint and discovery (do-harness)");
    const verify = CI.indexOf("canonical verification (verify-gate input)");
    expect(install).toBeGreaterThanOrEqual(0);
    expect(discover).toBeGreaterThan(install);
    expect(verify).toBeGreaterThan(discover);
  });
});
