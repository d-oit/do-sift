/**
 * CI contract tests: canonical verify commands (#180) + aggregate gate
 * (#182). The real-file test pins `.github/workflows/ci.yml` to the
 * contract in `scripts/ci-contract.ts`; the fixtures prove each invariant
 * fails when violated, not merely that today's file passes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { auditCiYaml, DETERMINISTIC_JOBS, parseCiJobs, REQUIRED_JOB_NAME } from "../ci-contract.js";

const REAL_CI = join(process.cwd(), ".github/workflows/ci.yml");

function gateYaml(overrides: { needs?: string; if?: string; name?: string } = {}): string {
  const needs =
    overrides.needs ??
    "      - check\n      - analytics\n      - check-windows\n      - container\n      - check-macos\n";
  const ifLine = overrides.if === null ? "" : `    if: ${overrides.if ?? "always()"}\n`;
  const nameLine = `    name: ${overrides.name ?? "verify-gate"}\n`;
  return `name: ci
on:
  pull_request:
jobs:
${needs ? "" : ""}  check:
    name: check (linux, node \${{ matrix.node-version }})
    runs-on: ubuntu-latest
    steps:
      - run: npm ci
      - run: npm run verify
      - run: npm run evals:dashboard
  analytics:
    name: analytics
    runs-on: ubuntu-latest
    steps:
      - run: npm ci
  container:
    name: container (build + smoke)
    runs-on: ubuntu-latest
    steps:
      - run: docker build -t do-sift:ci .
  check-windows:
    name: check (windows, build + fast)
    runs-on: windows-latest
    steps:
      - run: npm ci
      - run: npm run build
      - run: npm run verify:fast
      - run: npx vitest run packages/storage/test/backup.test.ts
  check-macos:
    name: check (macos, fast)
    runs-on: macos-latest
    steps:
      - run: npm ci
      - run: npm run verify:fast
      - run: npx vitest run packages/storage/test/backup.test.ts
      - run: npx vitest run packages/analytics/test
  ${REQUIRED_JOB_NAME}:
${nameLine}${ifLine}    needs:
${needs}    runs-on: ubuntu-latest
    steps:
      - run: echo ok
`;
}

describe("parseCiJobs", () => {
  it("ignores block-scalar run bodies and matrix entries", () => {
    const jobs = parseCiJobs(`
jobs:
  container:
    name: container (build + smoke)
    strategy:
      matrix:
        include:
          - { os: ubuntu-latest, node-version: 24 }
    steps:
      - run: |
          docker run -d --name x
          for attempt in $(seq 1 30); do
            curl -fsS http://127.0.0.1:18080/healthz
          done
      - run: docker build -t do-sift:ci .
`);
    expect(jobs.get("container")?.runs).toEqual(["docker build -t do-sift:ci ."]);
  });

  it("parses list-style needs", () => {
    const jobs = parseCiJobs(gateYaml());
    expect(jobs.get(REQUIRED_JOB_NAME)?.needs).toEqual([
      "check",
      "analytics",
      "check-windows",
      "container",
      "check-macos",
    ]);
  });
});

describe("auditCiJobs", () => {
  it("accepts a contract-conforming workflow", () => {
    expect(auditCiYaml(gateYaml())).toEqual([]);
  });

  it("fails when the gate job is missing", () => {
    const failures = auditCiYaml(gateYaml().replace(/  verify-gate:[\s\S]*$/, ""));
    expect(failures.some((f) => f.includes("verify-gate"))).toBe(true);
  });

  it("fails when a deterministic job is dropped from needs", () => {
    const failures = auditCiYaml(gateYaml({ needs: "      - check\n      - analytics\n" }));
    expect(failures.some((f) => f.includes("needs must equal"))).toBe(true);
  });

  it("fails when a need does not exist", () => {
    const failures = auditCiYaml(
      gateYaml({ needs: "      - check\n      - analytics\n      - container\n      - ghost\n" }),
    );
    expect(failures.some((f) => f.includes("ghost"))).toBe(true);
  });

  it("fails when the gate does not run under if: always()", () => {
    const failures = auditCiYaml(gateYaml({ if: "success()" }));
    expect(failures.some((f) => f.includes("if: always()"))).toBe(true);
  });

  it("fails when the gate name (the required context) drifts", () => {
    const failures = auditCiYaml(gateYaml({ name: "gate" }));
    expect(failures.some((f) => f.includes("name must be exactly"))).toBe(true);
  });

  it("fails when the gate has no name at all", () => {
    const failures = auditCiYaml(gateYaml().replace("    name: verify-gate\n", ""));
    expect(failures.some((f) => f.includes("name must be exactly"))).toBe(true);
  });

  it("fails when the check job re-spells verify's stages", () => {
    const failures = auditCiYaml(
      gateYaml().replace(
        "      - run: npm run verify\n",
        "      - run: npm run build\n      - run: npm run check\n      - run: npm run test:coverage\n",
      ),
    );
    expect(failures.some((f) => f.includes("canonical"))).toBe(true);
  });

  it("does not let the fast alias satisfy the plain verify requirement", () => {
    const failures = auditCiYaml(
      gateYaml().replace("      - run: npm run verify\n", "      - run: npm run verify:fast\n"),
    );
    expect(failures.some((f) => f.includes('must run "npm run verify"'))).toBe(true);
  });

  it("accepts the pipeline-wrapped verify command (log capture for #222)", () => {
    const failures = auditCiYaml(
      gateYaml().replace(
        "      - run: npm run verify\n",
        "      - run: npm run verify 2>&1 | tee verify-output.log\n",
      ),
    );
    expect(failures.some((f) => f.includes('must run "npm run verify"'))).toBe(false);
  });

  it("fails when the combined macOS runner drops analytics coverage", () => {
    const command = "npx vitest run packages/analytics/test";
    const workflow = gateYaml().replace(`      - run: ${command}\n`, "");
    expect(auditCiYaml(workflow)).toContain(`check-macos: must run "${command}"`);
  });

  it("fails when windows or macos drop verify:fast", () => {
    const failures = auditCiYaml(
      gateYaml().replaceAll("npm run verify:fast", "npm run check:fast"),
    );
    expect(failures.some((f) => f.includes("check-windows"))).toBe(true);
    expect(failures.some((f) => f.includes("check-macos"))).toBe(true);
  });

  it("fails when windows or macos drop the cross-OS backup suite (#330)", () => {
    const command = "npx vitest run packages/storage/test/backup.test.ts";
    const failures = auditCiYaml(gateYaml().replaceAll(`      - run: ${command}\n`, ""));
    expect(failures.some((f) => f.includes("check-windows"))).toBe(true);
    expect(failures.some((f) => f.includes("check-macos"))).toBe(true);
  });
});

describe("real .github/workflows/ci.yml", () => {
  const text = readFileSync(REAL_CI, "utf8");

  it("satisfies the full CI contract (#180 commands, #182 gate)", () => {
    expect(auditCiYaml(text)).toEqual([]);
  });

  it("pins macOS verification and analytics to one documented arm64 image (#312)", () => {
    expect(text.match(/runs-on: macos-26\n/g)).toHaveLength(1);
    expect(text).not.toContain("runs-on: macos-latest");
    // The x86_64 images are the ones with an announced end date
    // (actions/runner-images#13045); the pinned job must not drift back to one.
    expect(text).not.toMatch(/runs-on: macos-\d+-intel/);
    expect(text).not.toContain("{ os: macos-26");
  });

  it("gate needs every deterministic job", () => {
    const jobs = parseCiJobs(text);
    const gate = jobs.get(REQUIRED_JOB_NAME);
    expect(gate).toBeDefined();
    expect([...(gate?.needs ?? [])].sort()).toEqual([...DETERMINISTIC_JOBS].sort());
  });
});
