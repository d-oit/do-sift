/**
 * Guardrails Rego sync tests (plan 041). Every fixture is the shipped
 * guardrails.json or guardrails.rego with one targeted mutation, so each test
 * fails for exactly the drift it names. Pure: runs the same on Windows, Linux,
 * macOS, and WSL2.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GuardrailsPolicy } from "@do-sift/contracts";
import { checkGuardrailsSync } from "../sync.js";

const ROOT = process.cwd();
const REGO = readFileSync(join(ROOT, "policies", "guardrails.rego"), "utf8");
const CHECK_SCRIPT = join(ROOT, "scripts", "guardrails-check.ts");
const TSX_CLI = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");

function loadPolicy(): GuardrailsPolicy {
  const path = join(ROOT, "packages", "contracts", "src", "guardrails.json");
  return GuardrailsPolicy.parse(JSON.parse(readFileSync(path, "utf8")));
}

/** Apply literal replacements to the shipped Rego; each must match once. */
function regoWith(...pairs: Array<[string, string]>): string {
  let rego = REGO;
  for (const [from, to] of pairs) {
    expect(rego.split(from)).toHaveLength(2);
    rego = rego.replace(from, to);
  }
  return rego;
}

function expectFinding(findings: string[], ...parts: string[]): void {
  const hit = findings.some((f) => parts.every((part) => f.includes(part)));
  expect(hit, "expected a finding with " + parts.join(" + ") + " in:\n" + findings.join("\n")).toBe(
    true,
  );
}

describe("checkGuardrailsSync", () => {
  it("reports no findings for the shipped files", () => {
    expect(checkGuardrailsSync(loadPolicy(), REGO)).toEqual([]);
  });

  it("treats CRLF line endings exactly like LF (Windows checkouts)", () => {
    expect(checkGuardrailsSync(loadPolicy(), REGO.replace(/\n/gu, "\r\n"))).toEqual([]);
  });

  it("flags a JSON default-deny site missing from the Rego, naming the set", () => {
    const policy = loadPolicy();
    policy.siteAccess.defaultDenySites.push("example.com");
    expectFinding(checkGuardrailsSync(policy, REGO), "default_deny_sites", '"example.com"');
  });

  it("flags a stale Rego entry that the JSON no longer lists", () => {
    const rego = regoWith(['\t"captcha-service",\n', '\t"captcha-service",\n\t"captcha-farm",\n']);
    expectFinding(checkGuardrailsSync(loadPolicy(), rego), "prohibited_captcha", '"captcha-farm"');
  });

  it("does not accept a value that only appears in a comment", () => {
    const rego = regoWith(['\t"webdriver-masking",\n', '\t# retired: "webdriver-masking",\n']);
    expectFinding(
      checkGuardrailsSync(loadPolicy(), rego),
      "prohibited_stealth",
      '"webdriver-masking"',
    );
  });

  it("flags a value listed under the wrong set", () => {
    const rego = regoWith(
      ['\t"captcha-bypass",\n', ""],
      [
        '\t"proxy-rotation-for-evasion",\n',
        '\t"proxy-rotation-for-evasion",\n\t"captcha-bypass",\n',
      ],
    );
    const findings = checkGuardrailsSync(loadPolicy(), rego);
    expectFinding(findings, "prohibited_captcha", '"captcha-bypass"');
    expectFinding(findings, "prohibited_stealth", '"captcha-bypass"');
  });

  it("compares the consent, site-access, and site-scoped gates", () => {
    const policy = loadPolicy();
    policy.capabilities.browser.consentRequired = true;
    policy.capabilities.computer.siteAccessRequired = true;
    policy.capabilities.computer.siteScopedActions = ["open"];
    const findings = checkGuardrailsSync(policy, REGO);
    expectFinding(findings, "consent_required", '"browser"');
    expectFinding(findings, "site_access_required", '"computer"');
    expectFinding(findings, "site_scoped_actions", '"open"');
  });

  it("compares allowed actions per capability in both directions", () => {
    const policy = loadPolicy();
    policy.capabilities.browser.allowedActions.push("download");
    expectFinding(checkGuardrailsSync(policy, REGO), 'allowed_actions["browser"]', '"download"');

    const rego = regoWith([
      '"browser": {"navigate", "scroll", "type", "click"}',
      '"browser": {"navigate", "scroll", "type", "click", "key"}',
    ]);
    expectFinding(checkGuardrailsSync(loadPolicy(), rego), 'allowed_actions["browser"]', '"key"');
  });

  it("flags a capability that exists only in the Rego", () => {
    const rego = regoWith([
      "allowed_actions := {\n",
      'allowed_actions := {\n\t"network": {"fetch"},\n',
    ]);
    expectFinding(checkGuardrailsSync(loadPolicy(), rego), "allowed_actions", '"network"');
  });

  it("flags an unknown prohibited_* set in the Rego", () => {
    const rego = REGO + '\nprohibited_scraping := {"bulk-scrape"}\n';
    expectFinding(checkGuardrailsSync(loadPolicy(), rego), "prohibited_scraping");
  });

  it("fails closed when an expected data set is missing", () => {
    const rego = regoWith(["consent_required :=", "consent_needed :="]);
    expectFinding(checkGuardrailsSync(loadPolicy(), rego), "consent_required", "not found");
  });

  it("flags a lost default-deny decision", () => {
    const rego = regoWith(['default decision := "deny"', 'default decision := "allow"']);
    expectFinding(checkGuardrailsSync(loadPolicy(), rego), "default-deny");
  });

  it("reads set() as an empty set", () => {
    const policy = loadPolicy();
    policy.capabilities.computer.consentRequired = false;
    const rego = regoWith(['consent_required := {"computer"}', "consent_required := set()"]);
    expect(checkGuardrailsSync(policy, rego)).toEqual([]);
  });
});

describe("guardrails-check CLI (TypeScript floor)", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function writeCheckout(policyJson: string, rego: string): string {
    const root = mkdtempSync(join(tmpdir(), "do-sift-guardrails-check-"));
    roots.push(root);
    mkdirSync(join(root, "packages", "contracts", "src"), { recursive: true });
    mkdirSync(join(root, "policies"), { recursive: true });
    writeFileSync(join(root, "packages", "contracts", "src", "guardrails.json"), policyJson);
    writeFileSync(join(root, "policies", "guardrails.rego"), rego);
    return root;
  }

  function runCheck(root: string): { status: number | null; output: string } {
    const result = spawnSync(process.execPath, [TSX_CLI, CHECK_SCRIPT], {
      cwd: root,
      encoding: "utf8",
      timeout: 30_000,
    });
    return {
      status: result.status,
      output: [result.stdout, result.stderr, result.error?.message].filter(Boolean).join(""),
    };
  }

  it("passes for the shipped policy and Rego pair", () => {
    const shipped = readFileSync(
      join(ROOT, "packages", "contracts", "src", "guardrails.json"),
      "utf8",
    );
    const result = runCheck(writeCheckout(shipped, REGO));
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("PASS");
  });

  it("fails when parity holds but the browser scope lost navigate (INV-007)", () => {
    const policy = loadPolicy();
    policy.capabilities.browser.siteScopedActions = [];
    const rego = regoWith(["site_scoped_actions := {", "site_scoped_actions := set()\n#"]);
    // parity alone passes: the JSON and the Rego agree on the empty set
    expect(checkGuardrailsSync(policy, rego)).toEqual([]);
    const result = runCheck(writeCheckout(JSON.stringify(policy), rego));
    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain("INV-007");
    expect(result.output).toContain("siteScopedActions must include navigate");
  });
});
