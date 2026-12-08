import { describe, expect, it } from "vitest";
import { TENANT_SCOPE_MANIFEST } from "../tenant-scope-manifest.js";
import {
  checkTenantScope,
  validateTenantScopeManifest,
  type ScopeEntry,
  type ScopeKind,
  type TenantScopeInventory,
  type TenantScopeManifest,
} from "../tenant-scope.js";

const ROOT = process.cwd();

describe("tenant-scope inventory", () => {
  it("matches the reviewed manifest to current public exports and data entry points", () => {
    const { inventory, findings } = checkTenantScope(ROOT, TENANT_SCOPE_MANIFEST);

    expect(inventory.issues).toEqual([]);
    expect(inventory.exports).toContain("storage.Repositories.forTenant");
    expect(inventory.exports).toContain("mcpHost.composeMcpHost");
    expect(inventory.exports).toContain("storage.BudgetServiceError.kind");
    expect(inventory.exports).toContain("server.TenantAccessError.kind");
    expect(inventory.exports).toContain("storage.rrfFuse");
    expect(inventory.httpRoutes).toContain("http:path:/api/answer");
    expect(inventory.httpRoutes).toEqual(
      expect.arrayContaining([
        "http:dispatcher:handleAnswer",
        "http:dispatcher:handleResearch",
        "http:dispatcher:handleReadRoute",
        "http:dispatcher:handleReportExport",
        "http:dispatcher:handleWorkspaceRoute",
        "http:dispatcher:handleMembershipAdmin",
      ]),
    );
    expect(inventory.mcpTools).toContain("mcp:evidence");
    expect(inventory.cliCommands).toContain("cli:retention prune");
    expect(findings).toEqual([]);
  });

  it("fails closed on uncovered, stale, duplicate, invalid, and untested entries", () => {
    const inventory: TenantScopeInventory = {
      exports: ["current", "uncovered"],
      httpRoutes: [],
      mcpTools: [],
      cliCommands: [],
      issues: [],
    };
    const entry = (id: string, options: Partial<ScopeEntry> = {}): ScopeEntry => ({
      id,
      kind: "tenant-bound",
      contract: "reviewed scope contract",
      tests: ["scripts/test/tenant-scope.test.ts"],
      ...options,
    });
    const manifest: TenantScopeManifest = {
      exports: [
        entry("current", { contract: "", tests: [] }),
        entry("current"),
        entry("stale", { kind: "unknown" as ScopeKind, tests: ["missing.test.ts"] }),
        entry("directory", { tests: ["scripts"] }),
        entry("empty-test", { tests: [" "] }),
        entry("outside", { tests: ["../outside.test.ts"] }),
      ],
      httpRoutes: [],
      mcpTools: [],
      cliCommands: [],
    };

    const findings = validateTenantScopeManifest(inventory, manifest, ROOT);
    expect(findings).toEqual(
      expect.arrayContaining([
        "unclassified exports entry uncovered",
        "duplicate exports classification current",
        "missing scope contract for exports current",
        "missing behavior test for exports current",
        "invalid scope kind for exports stale: unknown",
        "missing behavior test for exports stale: missing.test.ts",
        "stale exports classification stale",
        "missing behavior test for exports directory: scripts",
        "missing behavior test for exports empty-test: empty path",
        "behavior test path escapes repository for exports outside: ../outside.test.ts",
      ]),
    );
  });
});
