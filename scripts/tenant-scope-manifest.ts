import type { ScopeEntry, TenantScopeManifest } from "./tenant-scope.js";

function rule(
  kind: ScopeEntry["kind"],
  contract: string,
  tests: readonly string[],
): Omit<ScopeEntry, "id"> {
  return { kind, contract, tests };
}

function entries(ids: readonly string[], classification: Omit<ScopeEntry, "id">): ScopeEntry[] {
  return ids.map((id) => ({ id, ...classification }));
}

const storageRepository = rule(
  "tenant-bound",
  "Repository instances are bound to one tenant; row operations also use the owner or row identity required by the operation.",
  ["tests/security/cross-tenant.test.ts", "packages/storage/test/repositories.test.ts"],
);
const storageScopeArgument = rule(
  "tenant-keyed",
  "Raw-client data access requires an explicit tenant scope and checks it against the authoritative owner row; no unscoped fallback.",
  ["tests/security/cross-tenant-scope.test.ts", "tests/security/tenant-scope-required.test.ts"],
);
const storagePure = rule(
  "pure",
  "Deterministic transformation, validation, configuration, or error value; no tenant data read or write.",
  [
    "packages/storage/test/retrieval.test.ts",
    "packages/storage/test/embeddings.test.ts",
    "packages/storage/test/retention.test.ts",
  ],
);
const storageContainers = rule(
  "container",
  "Aggregate or namespace only; each callable child has its own explicit tenant-scope classification.",
  ["tests/security/cross-tenant.test.ts", "packages/storage/test/repositories.test.ts"],
);
const storageMembership = rule(
  "tenant-keyed",
  "Membership operations name the tenant and user identities explicitly; tenant-of-user lookup is classified separately as a global identity index.",
  ["packages/storage/test/membership.test.ts", "packages/server/test/tenant-routing.test.ts"],
);
const storageBackup = rule(
  "global",
  "Backup and restore intentionally operate on the whole trusted database, not one tenant's rows.",
  ["packages/storage/test/backup.test.ts", "tests/security/tenant-scope-required.test.ts"],
);
const serverTenant = rule(
  "tenant-bound",
  "The authenticated principal supplies tenant and owner identity; runtime and request handlers bind storage to that principal before data access.",
  ["packages/server/test/tenant-routing.test.ts", "tests/security/cross-tenant.test.ts"],
);
const serverRuntimeFactory = rule(
  "tenant-bound",
  "Creates tenant-scoped runtimes from trusted configuration; request code must select them only after resolving the authenticated principal and membership.",
  ["packages/server/test/tenant-routing.test.ts"],
);
const serverDelegated = rule(
  "delegated",
  "This protocol adapter has no independent tenant authority; data access is delegated to host functions bound by the caller to one authenticated principal.",
  ["packages/server/test/mcp.test.ts", "tests/security/cross-tenant-scope.test.ts"],
);
const serverPure = rule(
  "pure",
  "Protocol, routing, rendering, or evidence-format helper; it performs no independent tenant data access.",
  [
    "packages/server/test/mcp.test.ts",
    "packages/server/test/workspaces.test.ts",
    "packages/server/test/answer.core.test.ts",
  ],
);
const serverRoute = rule(
  "pure",
  "Static HTTP route identity or grammar; tenant behavior is enforced by the mapped authenticated handler.",
  [
    "packages/server/test/workspaces.test.ts",
    "packages/server/test/membership-admin.test.ts",
    "packages/server/test/read-surface.test.ts",
  ],
);
const serverGlobal = rule(
  "global",
  "Process-wide listener or operational metrics; it is not a tenant data query and its route requires authentication where exposed.",
  ["packages/server/test/metrics.test.ts", "packages/server/test/tenant-routing.test.ts"],
);
const serverAdapter = rule(
  "adapter",
  "Adapter exposes configured provider or protocol capability; any tenant data is supplied through the caller-bound host.",
  ["packages/server/test/search-merge.test.ts", "packages/server/test/mcp.test.ts"],
);
const cliTenant = rule(
  "tenant-keyed",
  "Data-bearing CLI leaves require explicit tenant and, where applicable, owner identity; storage scope is exercised with foreign-tenant probes.",
  ["apps/cli/test/cli.test.ts", "tests/security/cross-tenant-scope.test.ts"],
);
const cliPure = rule(
  "pure",
  "Offline file-only operation; it does not query tenant data or contact a provider.",
  ["apps/cli/test/cli.test.ts"],
);
const cliBackup = rule(
  "global",
  "Backup creation intentionally operates on the whole trusted database, not one tenant's rows; it is an operator maintenance command.",
  ["apps/cli/test/cli.test.ts", "packages/storage/test/backup.test.ts"],
);

export const TENANT_SCOPE_MANIFEST: TenantScopeManifest = {
  exports: [
    ...entries(
      ["storage.Repositories", "storage.Repositories.tenants", "storage.TenantMembershipDirectory"],
      storageContainers,
    ),
    ...entries(
      [
        "storage.BudgetService",
        "storage.BudgetService.expireDue",
        "storage.BudgetService.heldForDay",
        "storage.BudgetService.reserve",
        "storage.BudgetService.settle",
        "storage.BudgetService.tenantId",
      ],
      rule(
        "tenant-bound",
        "Budget operations are bound to a tenant and reserve, settle, and report usage only inside that scope.",
        ["packages/storage/test/budget.test.ts", "tests/security/cross-tenant.test.ts"],
      ),
    ),
    ...entries(
      [
        "storage.CollectionsRepository",
        "storage.CollectionsRepository.addItem",
        "storage.CollectionsRepository.addNote",
        "storage.CollectionsRepository.allItems",
        "storage.CollectionsRepository.archive",
        "storage.CollectionsRepository.backfillEvidenceMetadata",
        "storage.CollectionsRepository.countItems",
        "storage.CollectionsRepository.create",
        "storage.CollectionsRepository.deleteNote",
        "storage.CollectionsRepository.get",
        "storage.CollectionsRepository.items",
        "storage.CollectionsRepository.itemsPage",
        "storage.CollectionsRepository.itemsUpTo",
        "storage.CollectionsRepository.list",
        "storage.CollectionsRepository.notes",
        "storage.CollectionsRepository.ownerId",
        "storage.CollectionsRepository.page",
        "storage.CollectionsRepository.removeItem",
        "storage.CollectionsRepository.tenantId",
        "storage.CollectionsRepository.update",
      ],
      rule(
        "tenant-bound",
        "Collection operations are bound to one tenant and owner; item, note, and report lookups cannot cross that boundary.",
        ["packages/storage/test/collections.test.ts", "tests/security/cross-tenant.test.ts"],
      ),
    ),
    ...entries(
      [
        "storage.JobQueue",
        "storage.JobQueue.complete",
        "storage.JobQueue.enqueue",
        "storage.JobQueue.fail",
        "storage.JobQueue.get",
        "storage.JobQueue.leaseNext",
        "storage.JobQueue.tenantId",
      ],
      rule(
        "tenant-bound",
        "Queue records and leases are scoped to the queue's tenant and owner identity.",
        ["packages/storage/test/jobs.test.ts", "tests/security/cross-tenant.test.ts"],
      ),
    ),
    ...entries(
      [
        "storage.Repositories.answers",
        "storage.Repositories.answers.findByCacheKey",
        "storage.Repositories.answers.get",
        "storage.Repositories.answers.insert",
        "storage.Repositories.answers.list",
        "storage.Repositories.answers.reportInput",
        "storage.Repositories.documents",
        "storage.Repositories.documents.findByUrl",
        "storage.Repositories.documents.get",
        "storage.Repositories.documents.idsByRequestIds",
        "storage.Repositories.documents.insert",
        "storage.Repositories.documents.linkByDocumentId",
        "storage.Repositories.documents.list",
        "storage.Repositories.documents.listPage",
        "storage.Repositories.episodes",
        "storage.Repositories.episodes.insert",
        "storage.Repositories.episodes.list",
        "storage.Repositories.feedback",
        "storage.Repositories.feedback.insert",
        "storage.Repositories.feedback.listByAnswer",
        "storage.Repositories.owners",
        "storage.Repositories.owners.ensure",
        "storage.Repositories.owners.get",
        "storage.Repositories.owners.list",
        "storage.Repositories.passages",
        "storage.Repositories.passages.compareSources",
        "storage.Repositories.passages.countByDocument",
        "storage.Repositories.passages.excerptsById",
        "storage.Repositories.passages.existingIds",
        "storage.Repositories.passages.get",
        "storage.Repositories.passages.insert",
        "storage.Repositories.passages.listByDocument",
        "storage.Repositories.passages.provenanceById",
        "storage.Repositories.requests",
        "storage.Repositories.requests.complete",
        "storage.Repositories.requests.completedSearches",
        "storage.Repositories.requests.create",
        "storage.Repositories.requests.fail",
        "storage.Repositories.requests.get",
        "storage.Repositories.tenantId",
        "storage.Repositories.tenants.addMember",
        "storage.Repositories.tenants.members",
      ],
      storageRepository,
    ),
    ...entries(
      ["storage.Repositories.forTenant"],
      rule(
        "delegated",
        "Creates a repository for a selected tenant; only trusted runtime code may choose that tenant after authentication and membership resolution.",
        ["packages/server/test/tenant-routing.test.ts", "tests/security/cross-tenant.test.ts"],
      ),
    ),
    ...entries(
      ["storage.Repositories.db"],
      rule(
        "global",
        "Raw client access is a trusted maintenance escape hatch with whole-database reach; it does not enforce tenant filters itself.",
        [
          "packages/storage/test/repositories.test.ts",
          "tests/security/tenant-scope-required.test.ts",
        ],
      ),
    ),
    ...entries(
      ["storage.Repositories.tenants.ensure", "storage.Repositories.tenants.get"],
      rule(
        "global",
        "Tenant creation and id lookup operate on the global tenant registry; callers must not use them to expose tenant data without authorization.",
        ["packages/storage/test/repositories.test.ts", "packages/storage/test/membership.test.ts"],
      ),
    ),
    ...entries(
      [
        "storage.SynthesisCallLogService",
        "storage.SynthesisCallLogService.list",
        "storage.SynthesisCallLogService.record",
        "storage.SynthesisCallLogService.tenantId",
        "storage.SynthesisCallLogService.totalCostMicroUsdForDay",
      ],
      rule(
        "tenant-bound",
        "Synthesis-call receipts and totals are scoped to the service's tenant.",
        [
          "packages/server/test/answer.synthesis-log.test.ts",
          "tests/security/cross-tenant.test.ts",
        ],
      ),
    ),
    ...entries(
      [
        "storage.TenantMembershipDirectory.add",
        "storage.TenantMembershipDirectory.changes",
        "storage.TenantMembershipDirectory.members",
        "storage.TenantMembershipDirectory.remove",
        "storage.TenantMembershipDirectory.roleOf",
      ],
      storageMembership,
    ),
    ...entries(
      ["storage.TenantMembershipDirectory.tenantsOf"],
      rule(
        "global",
        "User-to-tenant membership lookup is a global identity index; callers must supply the authenticated user identity.",
        ["packages/storage/test/membership.test.ts", "packages/server/test/tenant-routing.test.ts"],
      ),
    ),
    ...entries(
      [
        "storage.backfillPassageEmbeddings",
        "storage.backfillPassageNoiseClasses",
        "storage.executeOwnerRetention",
        "storage.getExistingModelDimension",
        "storage.hybridSearch",
        "storage.pruneMemberChangeLog",
        "storage.pruneOwnerHistory",
        "storage.searchByEmbedding",
        "storage.searchPassages",
        "storage.storePassageEmbeddings",
      ],
      storageScopeArgument,
    ),
    ...entries(
      ["storage.applyMigrations"],
      rule(
        "global",
        "Schema migration is a database-wide operator operation, not a tenant-scoped request API.",
        ["packages/storage/test/migrate.test.ts", "tests/security/tenant-scope-required.test.ts"],
      ),
    ),
    ...entries(
      ["storage.backupToFile", "storage.openRestore", "storage.verifyRestore"],
      storageBackup,
    ),
    ...entries(
      ["storage.createFastEmbedEmbedder"],
      rule(
        "adapter",
        "Local embedding adapter transforms caller-provided text; tenant persistence remains in explicitly scoped storage operations.",
        ["packages/storage/test/embeddings.test.ts"],
      ),
    ),
    ...entries(
      [
        "storage.BackupError",
        "storage.BudgetServiceError",
        "storage.BudgetServiceError.kind",
        "storage.COLLECTION_DESCRIPTION_MAX",
        "storage.COLLECTION_LIST_DEFAULT",
        "storage.COLLECTION_LIST_MAX",
        "storage.COLLECTION_NOTE_MAX",
        "storage.COLLECTION_TITLE_MAX",
        "storage.DEFAULT_MEMBER_CHANGE_RETENTION_DAYS",
        "storage.DEFAULT_RETENTION_CONFIG",
        "storage.DEFAULT_RETENTION_CONFIG.enabled",
        "storage.DEFAULT_TENANT_ID",
        "storage.EMBEDDING_MODEL_ID",
        "storage.EmptyVectorError",
        "storage.JobQueueError",
        "storage.MAX_EMBEDDING_CANDIDATES",
        "storage.MIN_MEMBER_CHANGE_RETENTION_DAYS",
        "storage.MigrationError",
        "storage.NonFiniteVectorError",
        "storage.SYNTHESIS_FAILURE_KINDS",
        "storage.SYSTEM_ACTOR",
        "storage.TENANT_MEMBER_CHANGE_LIMIT",
        "storage.VectorCountMismatchError",
        "storage.VectorDimensionMismatchError",
        "storage.VectorValidationError",
        "storage.assertLocalLibsqlUrl",
        "storage.assertTenantScope",
        "storage.blobToVector",
        "storage.buildMatchQuery",
        "storage.calculateSafeCutoff",
        "storage.calculateStartOfTodayUtc",
        "storage.cosineSimilarity",
        "storage.extractQueryTokens",
        "storage.hashMigrationSql",
        "storage.loadMigrations",
        "storage.RRF_K",
        "storage.rrfFuse",
        "storage.synthesisCostMicroUsd",
        "storage.parseIsoTimestamp",
        "storage.validateCutoffIso",
        "storage.validateMemberChangeRetentionDays",
        "storage.validateVector",
        "storage.vectorToBlob",
      ],
      storagePure,
    ),
    ...entries(
      [
        "server.ANSWER_BASIS_MESSAGES",
        "server.ANSWER_BASIS_MESSAGES.cross-question",
        "server.ANSWER_BASIS_MESSAGES.legacy",
        "server.ANSWER_BASIS_MESSAGES.run",
        "server.ANSWER_CACHED_PREFIX",
        "server.ANSWER_EVIDENCE_ONLY_MESSAGE",
        "server.ANSWER_FAILED_MESSAGE",
        "server.ANSWER_GROUNDED_MESSAGE",
        "server.ANSWER_PARTIAL_MESSAGE",
        "server.ANSWER_UNRESOLVED_LABEL",
        "server.AnswerCancelledError",
        "server.COMPARISON_MAX_SOURCES",
        "server.COMPARISON_MIN_SOURCES",
        "server.COMPARISON_SCHEMA_VERSION",
        "server.ComparisonError",
        "server.MergedSearchError",
        "server.DEFAULT_MAX_RESOLVED_TENANTS",
        "server.DEFAULT_PAGE",
        "server.JSON_RPC_ERRORS",
        "server.JSON_RPC_ERRORS.internalError",
        "server.JSON_RPC_ERRORS.invalidParams",
        "server.JSON_RPC_ERRORS.invalidRequest",
        "server.JSON_RPC_ERRORS.methodNotFound",
        "server.JSON_RPC_ERRORS.parseError",
        "server.RESEARCH_DIFF_SCHEMA_VERSION",
        "server.ResearchDiffError",
        "server.SERVER_INFO",
        "server.SERVER_INFO.name",
        "server.SERVER_INFO.version",
        "server.SUPPORTED_PROTOCOL_VERSIONS",
        "server.TenantAccessError",
        "server.TenantAccessError.kind",
        "server.WORKSPACES_PAGE",
        "server.assessClaims",
        "server.canonicalizeUrl",
        "server.compareEvidence",
        "server.createSession",
        "server.isWorkspacePath",
        "server.mergeSearchHits",
        "server.diffResearchRuns",
        "server.negotiateVersion",
        "server.parseWorkspaceRoute",
        "server.summarizeClaims",
        "server.validateArguments",
      ],
      serverPure,
    ),
    ...entries(
      [
        "server.COLLECTIONS_PATH",
        "server.COLLECTIONS_PREFIX",
        "server.COMPARE_PATH",
        "server.MEMBERSHIP_ADMIN_CHANGES_PATH",
        "server.MEMBERSHIP_ADMIN_PATH",
        "server.REPORT_EXPORT_PATH",
      ],
      serverRoute,
    ),
    ...entries(
      [
        "server.createAnswerService",
        "server.createResearchServer",
        "server.handleReportExport",
        "server.resolvePrincipalRuntime",
      ],
      serverTenant,
    ),
    ...entries(["server.createRuntime", "server.createRuntimeResolver"], serverRuntimeFactory),
    ...entries(
      ["mcpHost.composeMcpHost"],
      rule(
        "tenant-bound",
        "The local MCP host scopes every tool to its configured owner and tenant; tool arguments cannot select another owner or tenant.",
        ["packages/server/test/mcp.test.ts"],
      ),
    ),
    ...entries(["server.callTool", "server.handleLine", "server.handleMessage"], serverDelegated),
    ...entries(["server.createMergedSearchProvider", "server.listTools"], serverAdapter),
    ...entries(
      [
        "server.MetricsRegistry",
        "server.MetricsRegistry.observe",
        "server.MetricsRegistry.render",
        "server.listen",
      ],
      serverGlobal,
    ),
    ...entries(
      ["cli.runCli"],
      rule(
        "delegated",
        "The command dispatcher delegates data leaves to tenant-keyed storage and keeps file-only commands local; each leaf is classified below.",
        ["apps/cli/test/cli.test.ts", "tests/security/cross-tenant-scope.test.ts"],
      ),
    ),
  ],
  httpRoutes: [
    ...entries(
      ["http:path:/api/research", "http:path:/api/answer"],
      rule(
        "tenant-bound",
        "Authenticated request identity selects the tenant runtime; request fields cannot select a different tenant or owner.",
        ["packages/server/test/tenant-routing.test.ts", "tests/security/cross-tenant.test.ts"],
      ),
    ),
    ...entries(
      ["http:path:/api/evidence", "http:path:/api/answers"],
      rule(
        "tenant-bound",
        "Read routes derive tenant and owner from the authenticated principal and return only that principal's rows.",
        ["packages/server/test/read-surface.test.ts", "tests/security/cross-tenant.test.ts"],
      ),
    ),
    ...entries(
      ["http:path:/api/reports/export"],
      rule(
        "tenant-bound",
        "Stored report reads use the authenticated owner's answer or collection; stateless reports do not read storage.",
        ["packages/server/test/reports-export.test.ts", "tests/security/cross-tenant.test.ts"],
      ),
    ),
    ...entries(
      [
        "http:path:/api/collections",
        "http:prefix:/api/collections/",
        "http:path:/api/compare",
        "http:workspace-kind:compare",
        "http:workspace-kind:collections",
        "http:workspace-kind:collection",
        "http:workspace-kind:items",
        "http:workspace-kind:notes",
        "http:workspace-kind:item",
        "http:workspace-kind:note",
        "http:workspace-segment:items",
        "http:workspace-segment:notes",
        "http:workspace-item-kind:run",
        "http:workspace-item-kind:evidence",
      ],
      rule(
        "tenant-bound",
        "Workspace route grammar delegates reads and writes to handlers bound to the authenticated tenant and owner.",
        ["packages/server/test/workspaces.test.ts", "tests/security/cross-tenant.test.ts"],
      ),
    ),
    ...entries(
      [
        "http:path:/api/admin/members",
        "http:prefix:/api/admin/members/",
        "http:path:/api/admin/member-changes",
      ],
      rule(
        "tenant-bound",
        "Membership administration always derives the tenant from the authenticated principal and requires the stored owner role.",
        [
          "packages/server/test/membership-admin.test.ts",
          "packages/storage/test/membership.test.ts",
        ],
      ),
    ),
    ...entries(
      [
        "http:dispatcher:isReadPath",
        "http:dispatcher:handleReadRoute",
        "http:dispatcher:handleResearch",
        "http:dispatcher:handleAnswer",
        "http:dispatcher:handleReportExport",
        "http:dispatcher:isWorkspacePath",
        "http:dispatcher:handleWorkspaceRoute",
        "http:dispatcher:isMembershipAdminPath",
        "http:dispatcher:handleMembershipAdmin",
      ],
      rule(
        "tenant-bound",
        "Dispatcher predicates and handlers route each data-bearing request to its authenticated tenant-scoped runtime; path matching grants no authority.",
        [
          "packages/server/test/tenant-routing.test.ts",
          "packages/server/test/read-surface.test.ts",
          "packages/server/test/workspaces.test.ts",
          "packages/server/test/membership-admin.test.ts",
          "tests/security/cross-tenant.test.ts",
        ],
      ),
    ),
    ...entries(
      [
        "http:path:/healthz",
        "http:path:/readyz",
        "http:path:/",
        "http:path:/index.html",
        "http:path:/workspaces",
      ],
      rule(
        "pure",
        "Static liveness, readiness, or application page route; it does not return tenant records.",
        [
          "packages/server/test/server.research.test.ts",
          "packages/server/test/workspaces-console.e2e.test.ts",
        ],
      ),
    ),
    ...entries(
      ["http:path:/metrics"],
      rule(
        "global",
        "Operational metrics are process-wide; the HTTP route requires authentication and exposes no tenant corpus rows.",
        ["packages/server/test/metrics.test.ts"],
      ),
    ),
  ],
  mcpTools: entries(["mcp:search", "mcp:answer", "mcp:evidence"], serverDelegated),
  cliCommands: [
    ...entries(
      [
        "cli:owners list",
        "cli:usage show",
        "cli:evidence list",
        "cli:evidence export",
        "cli:research list",
        "cli:research show",
        "cli:research diff",
        "cli:report answer",
        "cli:report collection",
        "cli:collections backfill",
        "cli:retention prune",
        "cli:retention prune-changes",
      ],
      cliTenant,
    ),
    ...entries(["cli:backup create"], cliBackup),
    ...entries(["cli:analytics summarize", "cli:report verify"], cliPure),
  ],
};
