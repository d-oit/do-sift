import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { createClient } from "@libsql/client";
import { CapabilityError, Kernel, type PluginFactory } from "@do-sift/kernel";
import { Repositories, applyMigrations, loadMigrations, searchPassages } from "@do-sift/storage";
import { describe, expect, it } from "vitest";
import greeterJson from "../../packages/plugins/sample-greeter/plugin.json" with { type: "json" };
import { checkLinks } from "../docs/links.js";
import {
  hasChecks,
  hasNonEmptyRetrievalDataset,
  hasUniqueCorpusIds,
  hasValidRetrievalLabels,
} from "../invariant-guards.js";

const ROOT = process.cwd();
const TSX_CLI = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const POLICY_SCRIPT = join(ROOT, "scripts", "policy.ts");
const SKILLS_SCRIPT = join(ROOT, "scripts", "skills-check.ts");

interface InvariantDefinition {
  id: string;
  enforcedBy: string;
}

interface Probe {
  enforcedBy: string;
  run: () => Promise<void>;
}

const invariants = (
  JSON.parse(readFileSync(join(ROOT, "plans", "invariants.json"), "utf8")) as {
    invariants: InvariantDefinition[];
  }
).invariants;

function writeFixture(root: string, path: string, contents: string): void {
  const absolute = join(root, path);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, contents, "utf8");
}

function runScript(root: string, script: string): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [TSX_CLI, script], {
    cwd: root,
    encoding: "utf8",
    timeout: 30_000,
  });
  return {
    status: result.status,
    output: [result.stdout, result.stderr, result.error?.message].filter(Boolean).join(""),
  };
}

function expectPass(result: { status: number | null; output: string }): void {
  expect(result.status, result.output).toBe(0);
}

function expectViolation(result: { status: number | null; output: string }, marker: string): void {
  expect(result.status, result.output).not.toBe(0);
  expect(result.output).toContain(marker);
}

function policyFixture(invariantId: string, checkName: string): string {
  const root = mkdtempSync(join(tmpdir(), "do-sift-invariant-policy-"));
  writeFixture(
    root,
    "plans/invariants.json",
    JSON.stringify({
      invariants: [
        {
          id: invariantId,
          enforcedBy: `scripts/policy.ts (check ${checkName})`,
        },
      ],
    }),
  );
  writeFixture(root, "scripts/policy.ts", "export {};\n");
  writeFixture(
    root,
    "packages/contracts/src/sitepolicy.ts",
    'export const defaultDeny = ["linkedin.com"];\n',
  );
  if (checkName === "noStealthPatterns") {
    writeFixture(
      root,
      "packages/browser-driver/src/index.ts",
      [
        "/**",
        " * no stealth, captcha, or fingerprint examples.",
        " */",
        "export const allowed = true; // navigator.webdriver = false;",
        "export const another = true; /* captcha solving */",
        "",
      ].join("\n"),
    );
  }
  return root;
}

async function policyRejects(
  invariantId: string,
  checkName: string,
  addViolation: (root: string) => void,
  marker: string,
): Promise<void> {
  const root = policyFixture(invariantId, checkName);
  try {
    expectPass(runScript(root, POLICY_SCRIPT));
    addViolation(root);
    expectViolation(runScript(root, POLICY_SCRIPT), marker);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function probePythonPolicy(): Promise<void> {
  await policyRejects(
    "INV-001",
    "noPython",
    (root) => writeFixture(root, "packages/fixture/forbidden.py", ""),
    "authored Python file",
  );
  await policyRejects(
    "INV-001",
    "noPython",
    (root) => writeFixture(root, "requirements.txt", ""),
    "Python manifest",
  );
  await policyRejects(
    "INV-001",
    "noPython",
    (root) => {
      const interpreter = ["py", "thon", "3"].join("");
      const pipCommand = ["-m ", "p", "ip"].join("");
      writeFixture(
        root,
        "packages/fixture/runner.ts",
        `const command = "${interpreter} ${pipCommand}";\n`,
      );
    },
    "possible Python invocation",
  );
  const root = policyFixture("INV-001", "noPython");
  const outside = mkdtempSync(join(tmpdir(), "do-sift-policy-outside-"));
  try {
    writeFixture(outside, "requirements.txt", "");
    symlinkSync(outside, join(root, "packages", "linked"), "junction");
    expectPass(runScript(root, POLICY_SCRIPT));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
}

async function probeSkills(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "do-sift-invariant-skills-"));
  const skillPath = ".agents/skills/probe/SKILL.md";
  const body = "A fixture procedure describes a bounded local validation step. ".repeat(5);
  const skill = (name: string) =>
    `---\nname: ${name}\ndescription: A deterministic fixture skill for checker validation.\n---\n\n${body}`;
  try {
    writeFixture(root, "package.json", JSON.stringify({ scripts: {} }));
    writeFixture(root, skillPath, skill("probe"));
    expectPass(runScript(root, SKILLS_SCRIPT));
    writeFixture(root, skillPath, skill("mismatched-name"));
    expectViolation(runScript(root, SKILLS_SCRIPT), "frontmatter.name");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function probeKernelGrants(): Promise<void> {
  const name = "invariant-paid-probe";
  const kernel = new Kernel("local");
  const plugin = {
    ...greeterJson,
    name,
    kind: "model",
    capabilities: ["paid"],
    permissions: { networkHosts: [], secrets: [] },
  };
  const factory: PluginFactory = () => ({ activate() {}, deactivate() {} });
  kernel.register(plugin, factory);

  await expect(kernel.activate(name)).rejects.toBeInstanceOf(CapabilityError);
  kernel.grant(name, "paid");
  await expect(kernel.activate(name)).resolves.toBeUndefined();
}

async function probeEvalGuards(): Promise<void> {
  const corpus = [{ id: "passage-1" }, { id: "passage-2" }];
  const queries = [{ question: "How?", relevant: ["passage-1"], k: 1 }];
  const dataset = { corpus, queries };
  const corpusIds = new Set(corpus.map((passage) => passage.id));

  expect(hasChecks(0)).toBe(false);
  expect(hasChecks(1)).toBe(true);
  expect(hasNonEmptyRetrievalDataset(dataset)).toBe(true);
  expect(hasNonEmptyRetrievalDataset({ corpus: [], queries })).toBe(false);
  expect(hasNonEmptyRetrievalDataset({ corpus, queries: [] })).toBe(false);
  expect(hasUniqueCorpusIds(corpus)).toBe(true);
  expect(hasUniqueCorpusIds([...corpus, corpus[0]!])).toBe(false);
  expect(hasValidRetrievalLabels(queries, corpusIds)).toBe(true);
  expect(
    hasValidRetrievalLabels([{ question: "How?", relevant: ["missing"], k: 1 }], corpusIds),
  ).toBe(false);
}

async function probeTenantIsolation(): Promise<void> {
  const client = createClient({ url: ":memory:" });
  try {
    await applyMigrations(client, loadMigrations("migrations"));
    const acme = new Repositories(client, "acme");
    const globex = new Repositories(client, "globex");
    const ownerId = "owner-acme";
    await acme.owners.ensure(ownerId, "Acme owner");
    await globex.owners.ensure("owner-globex", "Globex owner");

    const documentId = await acme.documents.insert({
      ownerId,
      canonicalUrl: "https://docs.test/acme",
      originalUrl: "https://docs.test/acme",
      contentHash: "hash-acme",
      fetchedAt: "2026-12-01T00:00:00Z",
      rawText: "bm25 ranking evidence",
    });
    await acme.passages.insert({
      ownerId,
      documentId,
      excerpt: "bm25 ranker evidence belonging to acme",
      extractionStatus: "ok",
    });

    const ownEvidence = await searchPassages(
      client,
      ownerId,
      "how does bm25 ranking work?",
      10,
      undefined,
      undefined,
      undefined,
      "acme",
    );
    const crossTenantEvidence = await searchPassages(
      client,
      ownerId,
      "how does bm25 ranking work?",
      10,
      undefined,
      undefined,
      undefined,
      "globex",
    );
    expect(ownEvidence).toHaveLength(1);
    expect(crossTenantEvidence).toEqual([]);
  } finally {
    await client.close();
  }
}

async function probeMarkdownLinks(): Promise<void> {
  const broken = checkLinks({
    files: new Map([["docs/index.md", "[missing](missing.md#overview)\n"]]),
    scan: ["docs/index.md"],
  });
  expect(broken).toContainEqual({
    file: "docs/index.md",
    line: 1,
    target: "missing.md#overview",
    reason: "missing-file",
  });

  const valid = checkLinks({
    files: new Map([
      ["docs/index.md", "[guide](guide.md#overview)\n"],
      ["docs/guide.md", "# Overview\n"],
    ]),
    scan: ["docs/index.md"],
  });
  expect(valid).toEqual([]);
}

const probes: Record<string, Probe | undefined> = {
  "INV-001": {
    enforcedBy: "scripts/policy.ts (check noPython)",
    run: probePythonPolicy,
  },
  "INV-002": {
    enforcedBy: "scripts/skills-check.ts",
    run: probeSkills,
  },
  "INV-003": {
    enforcedBy: "packages/kernel/test/kernel.test.ts (guard tests)",
    run: probeKernelGrants,
  },
  "INV-004": {
    enforcedBy: "scripts/policy.ts (check noStealthPatterns)",
    run: () =>
      policyRejects(
        "INV-004",
        "noStealthPatterns",
        (root) =>
          writeFixture(
            root,
            "packages/browser-driver/src/harness.ts",
            "navigator.webdriver = false;\n",
          ),
        "navigator.webdriver override",
      ),
  },
  "INV-005": {
    enforcedBy: "scripts/policy.ts (check noSecretLikeFiles) + secret scanning",
    run: () =>
      policyRejects(
        "INV-005",
        "noSecretLikeFiles",
        (root) => writeFixture(root, "packages/fixture/id_rsa", ""),
        "secret-like file present",
      ),
  },
  "INV-006": {
    enforcedBy: "scripts/eval.ts + scripts/check.ts",
    run: probeEvalGuards,
  },
  "INV-007": {
    enforcedBy: "scripts/policy.ts (check defaultDenyList)",
    run: () =>
      policyRejects(
        "INV-007",
        "defaultDenyList",
        (root) =>
          writeFixture(
            root,
            "packages/contracts/src/sitepolicy.ts",
            'export const defaultDeny = ["example.org"];\n',
          ),
        "default deny list no longer includes linkedin.com",
      ),
  },
  "INV-008": {
    enforcedBy: "tests/security/cross-tenant.test.ts + tests/security/cross-tenant-scope.test.ts",
    run: probeTenantIsolation,
  },
  "INV-009": {
    enforcedBy: "scripts/markdown-links.ts",
    run: probeMarkdownLinks,
  },
};

describe("behavior-backed invariant enforcement probes", () => {
  it("has exactly one probe for every registered invariant", () => {
    expect(Object.keys(probes).sort()).toEqual(invariants.map(({ id }) => id).sort());
  });

  // Probes spawn child processes; allow a bounded minute for the full probe under load.
  it.each(invariants)(
    "$id rejects a violation and accepts a valid control",
    async (invariant) => {
      const probe = probes[invariant.id];
      if (probe === undefined)
        throw new Error(`No behavioral probe registered for ${invariant.id}`);
      expect(probe.enforcedBy).toBe(invariant.enforcedBy);
      await probe.run();
    },
    60_000,
  );
});
