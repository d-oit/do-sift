import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const WORKFLOWS = join(process.cwd(), ".github/workflows");
const AUTO_RELEASE = readFileSync(join(WORKFLOWS, "auto-release.yml"), "utf8");
const RELEASE = readFileSync(join(WORKFLOWS, "release.yml"), "utf8");
const VERIFY_RELEASE = readFileSync(join(WORKFLOWS, "verify-release.yml"), "utf8");

function jobBlock(source: string, name: string): string {
  const lines = source.split(/\r?\n/u);
  const start = lines.findIndex((line) => line === `  ${name}:`);
  if (start < 0) throw new Error(`missing workflow job ${name}`);
  const next = lines.findIndex(
    (line, index) => index > start && /^  [A-Za-z0-9_-]+:\s*$/u.test(line),
  );
  return lines.slice(start, next < 0 ? undefined : next).join("\n");
}

function runBodies(source: string): string[] {
  const lines = source.split(/\r?\n/u);
  const bodies: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const match = /^(\s*)run:\s*[|>-]\s*$/u.exec(lines[index] ?? "");
    if (!match) continue;
    const indent = match[1]?.length ?? 0;
    const body: string[] = [];
    for (let cursor = index + 1; cursor < lines.length; cursor++) {
      const line = lines[cursor] ?? "";
      if (line.trim() === "") {
        body.push("");
        continue;
      }
      const leading = /^\s*/u.exec(line)?.[0].length ?? 0;
      if (leading <= indent) break;
      body.push(line.slice(indent + 2));
    }
    bodies.push(body.join("\n"));
  }
  return bodies;
}

describe("release workflow boundaries", () => {
  it("derives only after successful main CI and removes the silent-green path", () => {
    expect(AUTO_RELEASE).toContain("workflow_run:");
    expect(AUTO_RELEASE).toContain("workflows: [ci]");
    expect(AUTO_RELEASE).toContain("types: [completed]");
    expect(AUTO_RELEASE).toContain("branches: [main]");
    expect(AUTO_RELEASE).not.toMatch(/^\s{2}push:/mu);
    expect(AUTO_RELEASE).toContain("conclusion == 'success'");
    expect(AUTO_RELEASE).toContain("release-identity.ts require-main");
    expect(AUTO_RELEASE).not.toContain("|| true");
    const shell = runBodies(AUTO_RELEASE).join("\n");
    expect(shell).not.toMatch(
      /\bgit\s+tag\s+(?:-a\b|--annotate\b|-s\b|--sign\b|-d\b|--delete\b|-f\b|--force\b|v[0-9])/iu,
    );
    expect(shell).not.toMatch(/\bgh\s+release\s+(?:create|upload|edit|delete)\b/iu);
  });

  it("keeps inputs out of shell source and performs no public release or publish writes", () => {
    const shell = runBodies(RELEASE).join("\n");
    expect(shell).not.toMatch(/\$\{\{\s*inputs\./u);
    expect(RELEASE).not.toMatch(
      /^\s+(?:contents|actions|packages|deployments|id-token):\s*write\s*$/mu,
    );
    expect(shell).not.toMatch(/\b(?:npm\s+publish|docker\s+push|git\s+tag)\b/iu);
    expect(shell).not.toMatch(/\bgh\s+release\s+(?:create|upload|edit|delete)\b/iu);
    expect(RELEASE).toContain("release-identity.ts resolve");
    expect(RELEASE).toContain("actions/upload-artifact@");
  });
  it("verifies published releases through trusted default-branch dispatch", () => {
    const shell = runBodies(VERIFY_RELEASE).join("\n");
    expect(VERIFY_RELEASE).toContain("repository_dispatch:");
    expect(VERIFY_RELEASE).toContain("types: [verify-release]");
    expect(VERIFY_RELEASE).not.toContain("workflow_dispatch:");
    expect(VERIFY_RELEASE).toContain("github.event.client_payload.tag");
    expect(VERIFY_RELEASE).toContain("github.ref == 'refs/heads/main'");
    expect(VERIFY_RELEASE).toContain("ref: ${{ github.sha }}");
    expect(VERIFY_RELEASE).toContain("fetch-depth: 0");
    expect(VERIFY_RELEASE).toContain("statuses: write");
    expect(VERIFY_RELEASE).not.toMatch(
      /^\s+(?:contents|actions|packages|deployments|id-token):\s*write\s*$/mu,
    );
    expect(shell).not.toMatch(/\$\{\{\s*inputs\./u);
    expect(shell).toContain("release-identity.ts verify-published");
    expect(shell).toContain("release-assets.ts check");
    expect(shell).toContain('context="release/verified/$RELEASE_TAG"');
    expect(shell).not.toMatch(/\b(?:npm\s+publish|docker\s+push|git\s+tag)\b/iu);
    expect(shell).not.toMatch(/\bgh\s+release\s+(?:create|upload|edit|delete)\b/iu);
  });

  it("uses the trusted workflow commit for candidate validation and skips verified recovery", () => {
    const resolve = jobBlock(RELEASE, "resolve");
    expect(resolve).toContain('if [ "$mode" = "recovery" ]; then');
    expect(resolve).toContain("skip_validation=true");
    for (const name of ["preflight", "validate"]) {
      const block = jobBlock(RELEASE, name);
      const checkout = block.indexOf("ref: ${{ github.sha }}");
      const install = block.indexOf("run: npm ci");
      expect(checkout, `${name} trusted workflow checkout`).toBeGreaterThanOrEqual(0);
      expect(block).toContain("needs.resolve.outputs.skip_validation");
      expect(block).not.toMatch(/ref:\s*\$\{\{\s*needs\.resolve\.outputs\.release_sha\s*\}\}/u);
      expect(install, `${name} dependency install`).toBeGreaterThan(checkout);
      expect(block).not.toContain("cache: npm");
      if (name === "validate") {
        const run = runBodies(block).join("\n");
        const tokenUnset = run.indexOf("unset GH_TOKEN");
        const notesHelper = run.indexOf("bash scripts/release-notes.sh compose");
        expect(tokenUnset).toBeGreaterThanOrEqual(0);
        expect(notesHelper).toBeGreaterThan(tokenUnset);
      }
    }
  });
});
