/** Packaged server entrypoint (OPS-05): env -> config, then compose the app. Fixtures and composition types live in sibling modules. */
import { createClient } from "@libsql/client";
import {
  AuthService,
  JwksOidcVerifier,
  StaticOidcVerifier,
  isLoopbackAddress,
  type OidcVerifier,
} from "@do-sift/auth";
import {
  MAX_COLLECTION_REPORT_ATTACHMENTS,
  assertCollectionReportSize,
  buildAnswerReport,
  buildCollectionReport,
  type ModelProvider,
  type SearchProvider,
  type TenantRole,
} from "@do-sift/contracts";
import { FakeModelProvider, FakeSearchProvider } from "@do-sift/fake-providers";
import { createOidcAuthPlugin } from "@do-sift/plugin-auth-oidc";
import { createReadabilityExtractor } from "@do-sift/plugin-extract-readability";
import type { PageContent } from "@do-sift/plugin-harness-research";
import { createOpenAICompatModel } from "@do-sift/plugin-model-openai-compat";
import { createModelRouter } from "@do-sift/plugin-model-router";
import { createMarginaliaSearch, pageHtmlToText } from "@do-sift/plugin-search-marginalia";
import { createSiteAccessPolicy } from "@do-sift/plugin-policy-siteaccess";
import { USER_AGENT } from "@do-sift/contracts";
import { createWikipediaSearch, wikipediaExtractUrl } from "@do-sift/plugin-search-wikipedia";
import { pinnedFetch, safeFetch, type DnsResolver, type FetchLike } from "@do-sift/safe-fetch";
import {
  MetricsRegistry,
  createMergedSearchProvider,
  createResearchServer,
  createRuntime,
  createRuntimeResolver,
  listen,
  resolvePrincipalRuntime,
  type ResearchRunOutcome,
  type ResearchServerOptions,
  type CollectionsHandlers,
  type CompareHandlers,
  type StoredReportHandlers,
  type SynthesisAuditEvent,
} from "@do-sift/server";
import {
  applyMigrations,
  CollectionsRepository,
  createFastEmbedEmbedder,
  loadMigrations,
  Repositories,
  SYNTHESIS_FAILURE_KINDS,
  SynthesisCallLogService,
  TenantMembershipDirectory,
  type SynthesisFailureKind,
  type TextEmbedder,
} from "@do-sift/storage";
import { parseEnvConfig, type AppConfig } from "./config.js";
import type { ComposeDeps, ComposedApp } from "./compose-contracts.js";
import {
  FIXTURE_PAGES,
  FIXTURE_SEARCH_HITS,
  MARGINALIA_TERMS,
  WIKIPEDIA_TERMS,
  modelLabel,
  realDns,
} from "./fixtures.js";
export type { ComposeDeps } from "./compose-contracts.js";
export type { ComposedApp } from "./compose-contracts.js";

/**
 * USD per 1M tokens → integer micro-USD per 1M tokens (money never a float in
 * the database). Rounded, not truncated: a stored price must never understate
 * the price the router enforced.
 */
export function usdPer1MToMicroUsd(usdPer1M: number): number {
  return Math.round(usdPer1M * 1_000_000);
}

/** Map a provider/router failure kind onto the log's closed enum. */
export function toSynthesisFailureKind(kind: string): SynthesisFailureKind {
  return (SYNTHESIS_FAILURE_KINDS as readonly string[]).includes(kind)
    ? (kind as SynthesisFailureKind)
    : "unknown";
}

export async function composeApp(config: AppConfig, deps: ComposeDeps = {}): Promise<ComposedApp> {
  if (config.devBypass && !isLoopbackAddress(config.host)) {
    throw new Error("dev bypass requires a loopback host; refusing a remotely reachable bypass");
  }
  const client = createClient({ url: deps.dbUrl ?? config.dbUrl });
  const repositories = new Repositories(client);
  await applyMigrations(client, loadMigrations(config.migrationsDir));
  for (const owner of config.owners) {
    await repositories.owners.ensure(owner, owner);
  }
  // Multi-tenant mode: tenants exist before any member or data references
  // them. Membership rows are NOT seeded here — granting a user access to a
  // tenant is an explicit operator act (docs/multi-tenant-auth.md).
  for (const tenant of config.tenants) {
    await repositories.tenants.ensure(tenant, tenant);
  }

  // Site-access policy governs every live fetch (exhaustive when the
  // operator allowlist is set; the shipped deny list stays absolute).
  const siteAccess = createSiteAccessPolicy();
  await siteAccess.activate({
    events: { emit: () => {} },
    config: { allowlist: config.fetchAllowlist },
  } as unknown as Parameters<typeof siteAccess.activate>[0]);

  /**
   * SRC-24 (R-11 closure completed for search API calls): the adapters'
   * default transport is pinnedFetch — the same guard pipeline and
   * pinned connect as content fetches, in transport-only mode (the
   * adapters own their 429/502/503/504 envelopes and JSON validation).
   * Hermetic tests injecting deps.fetchImpl delegate unchanged. The
   * 15s backstop sits above the adapters' own 10s envelopes so THEIR
   * timeout mapping (and receipt text) fires first.
   */
  const adapterFetch: FetchLike =
    deps.fetchImpl ??
    pinnedFetch({
      dns: deps.dns ?? realDns,
      checkHost: (host) => siteAccess.assertAllowed(host),
      timeoutMs: 15_000,
    });
  let search: SearchProvider;
  let fetchPage: (fetchUrl: string, signal?: AbortSignal) => Promise<PageContent>;
  let extract: ((text: string) => Array<{ text: string; status: "ok" | "partial" }>) | undefined;

  if (config.searchProviders[0] === "fixture") {
    search = new FakeSearchProvider({ hits: FIXTURE_SEARCH_HITS });
    fetchPage = async (fetchUrl) => {
      const page = FIXTURE_PAGES[fetchUrl];
      if (page === undefined) {
        throw new Error(`fixture page store has no page for ${fetchUrl}`);
      }
      return { text: page.text, contentType: "text/html" };
    };
  } else {
    // Live mode: terms-gated adapters plus the real fetch path —
    // safe-fetch (scheme/IP/redirect/DNS/size/time/MIME guards) with every
    // hop checked against the site-access policy. The same policy backs
    // the adapters' manifest-host assertions in this host-direct
    // composition. SRC-16: multiple providers compose into ONE merged
    // provider (fan-out + interleave + dedup) so both recall bases feed
    // every run.
    const liveAdapters: SearchProvider[] = [];
    for (const choice of config.searchProviders) {
      if (choice === "marginalia") {
        // SRC-15 + EXT-01: the second provider. Keyless legacy path by
        // default; a configured secret NAME switches to the keyed api2
        // endpoint. The value comes from the process environment (production)
        // or the injected test seam — never from config, never logged.
        let apiKeySecret: string | undefined;
        let resolvedKey: string | undefined;
        if (config.searchApiKeySecret !== undefined) {
          apiKeySecret = config.searchApiKeySecret;
          resolvedKey = deps.searchApiKey ?? process.env[config.searchApiKeySecret];
          if (resolvedKey === undefined || resolvedKey === "") {
            throw new Error(
              "DO_SIFT_SEARCH_API_KEY_SECRET is set but its env var holds no value (set it or inject the test seam) — refusing to start half-configured instead of silently falling back to the shared public path",
            );
          }
        }
        const marginalia = createMarginaliaSearch({
          fetchImpl: adapterFetch,
          ...(deps.retryCapMs === undefined ? {} : { retryCapMs: deps.retryCapMs }),
        });
        await marginalia.activate({
          events: { emit: () => {} },
          pluginName: "search-marginalia",
          config: {
            ...MARGINALIA_TERMS,
            ...(apiKeySecret === undefined ? {} : { apiKeySecret }),
          },
          network: { assertHostAllowed: (host: string) => siteAccess.assertAllowed(host) },
          // Host-direct composition: the only secret name this activation may
          // read is the one config named (kernel parity, CORE-02).
          secrets: {
            assertNameAllowed: (name: string) => {
              if (name !== apiKeySecret) throw new Error(`secret "${name}" is not configured`);
            },
            resolve: async (name: string) => {
              if (name !== apiKeySecret || resolvedKey === undefined) {
                throw new Error(`secret "${name}" is not configured`);
              }
              return resolvedKey;
            },
          },
        } as unknown as Parameters<typeof marginalia.activate>[0]);
        liveAdapters.push(marginalia);
      } else if (choice === "wikipedia") {
        const wikipedia = createWikipediaSearch({ fetchImpl: adapterFetch });
        await wikipedia.activate({
          events: { emit: () => {} },
          pluginName: "search-wikipedia",
          config: { ...WIKIPEDIA_TERMS },
          network: { assertHostAllowed: (host: string) => siteAccess.assertAllowed(host) },
        } as unknown as Parameters<typeof wikipedia.activate>[0]);
        liveAdapters.push(wikipedia);
      }
    }
    search =
      liveAdapters.length === 1
        ? liveAdapters[0]!
        : createMergedSearchProvider(liveAdapters as [SearchProvider, SearchProvider]);

    // SRC-03 extraction: readability over fetched HTML (offline plugin).
    const readability = createReadabilityExtractor();
    await readability.activate({
      pluginName: "extract-readability",
      kind: "extractor",
      config: {},
      logger: { info: () => {}, warn: () => {} },
      network: {
        assertHostAllowed: (host: string) => {
          throw new Error(`extract-readability must not fetch (asked for ${host})`);
        },
      },
      secrets: { assertNameAllowed: () => {}, resolve: async () => "" },
      events: { emit: () => {} },
    } as unknown as Parameters<typeof readability.activate>[0]);
    extract = (text) => readability.extract(text);

    const dns: DnsResolver = deps.dns ?? realDns;
    const wikiInComposition = config.searchProviders.includes("wikipedia");
    fetchPage = async (fetchUrl: string, signal?: AbortSignal) => {
      // SRC-16: DUAL content path per hit URL. A wiki URL in a composition
      // that includes wikipedia maps to the plain-text extract endpoint
      // (SRC-07 — no HTML-stripping pipeline for wiki pages); anything
      // else goes through the generic safe-fetch path with the SRC-15
      // pre-pass (marginalia hits are arbitrary web URLs — the SRC-06
      // general live-fetch path, every hop site-access-checked).
      const extractApiUrl = wikiInComposition ? wikipediaExtractUrl(fetchUrl) : undefined;
      if (extractApiUrl === undefined) {
        if (wikiInComposition && config.searchProviders.length === 1) {
          throw new Error(`unsupported content url in wikipedia mode: ${fetchUrl}`);
        }
        const result = await safeFetch(fetchUrl, {
          maxBytes: 2_000_000,
          timeoutMs: 10_000,
          maxRedirects: 3,
          headers: { "user-agent": USER_AGENT },
          dns,
          // SRC-23 (R-11 closure): no fetchImpl in production — safe-fetch
          // uses its pinned-IP transport, connecting to an address the
          // guard validated instead of re-resolving. Injected fetchImpl
          // (hermetic tests) delegates as before.
          ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
          ...(signal === undefined ? {} : { signal }),
          checkHost: (host) => siteAccess.assertAllowed(host),
        });
        // SRC-15: HTML → text pre-pass (plugin-owned) before the
        // text-block readability extractor — raw markup must not reach
        // stored passages (F1 lesson). The extractor still runs on the
        // result via the shared live-mode wiring.
        return { text: pageHtmlToText(result.text), contentType: "text/plain" };
      }
      // SRC-07: content comes from the plain-text extract endpoint — no
      // HTML stripping pipeline exists, so template metadata cannot leak
      // into passages (QUAL run-001 finding F1). Same guards, same host.
      const result = await safeFetch(extractApiUrl, {
        maxBytes: 2_000_000,
        timeoutMs: 10_000,
        maxRedirects: 3,
        // The 2026 Wikimedia UA policy: descriptive UA on all requests;
        // Node's generic default is block-eligible and lands in the
        // 10 req/min unidentified rate class instead of 200 req/min.
        headers: { "user-agent": USER_AGENT, accept: "application/json" },
        dns,
        ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
        ...(signal === undefined ? {} : { signal }),
        checkHost: (host) => siteAccess.assertAllowed(host),
      });
      // formatversion=2 (SRC-09): query.pages is an ARRAY. The v1 map
      // shape is tolerated for robustness, but the expected shape is v2.
      const body = JSON.parse(result.text) as {
        query?: {
          pages?: Record<string, { extract?: unknown }> | Array<{ extract?: unknown }>;
        };
      };
      const pages = body.query?.pages;
      const page = Array.isArray(pages) ? pages[0] : Object.values(pages ?? {})[0];
      const extract = page?.extract;
      if (typeof extract !== "string" || extract === "") {
        throw new Error(`no plain-text extract returned for ${fetchUrl}`);
      }
      // SRC-08: explaintext keeps wikitext-style heading markers
      // ("== Early life and education ==" — observed verbatim in the
      // QUAL run-002/003 captures). Drop standalone heading-marker
      // lines — a bare heading fragment is itself the noise class the
      // QUAL scorecard penalizes — and collapse the runs they leave.
      // Prose never starts a line with '==', so a single '=' in text
      // survives.
      const prose = extract
        .split("\n")
        .filter((line) => !/^={2,}\s*[^=].*={2,}$/u.test(line.trim()))
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      return { text: prose, contentType: "text/plain" };
    };
  }

  let embedder: TextEmbedder | undefined;
  if (config.embedder === "fastembed") {
    embedder = await createFastEmbedEmbedder();
  }

  let model: ModelProvider | undefined;
  /** EXT-02: verified price metadata of the composed model, if any. */
  let modelPricing: { inputPer1M: number; outputPer1M: number } | undefined;
  if (config.modelProvider === "fixture") {
    model = new FakeModelProvider();
  } else if (config.modelProvider === "openai-compat" && config.modelOpenAI !== undefined) {
    const oc = config.modelOpenAI;
    modelPricing = oc.pricing;
    // Key discipline: the secret NAME comes from config; the VALUE comes
    // from the process environment (production) or the injected test seam —
    // never a config file, never logged. useApiKey=false forces keyless
    // even when a secret is named (the operator kill-switch).
    let apiKey: string | undefined;
    if (oc.useApiKey && oc.apiKeySecret !== undefined) {
      const resolved = deps.modelApiKey ?? process.env[oc.apiKeySecret];
      if (resolved === undefined || resolved === "") {
        throw new Error(
          "DO_SIFT_MODEL_API_KEY_SECRET is set but its env var holds no value (set it or inject the test seam) — refusing to start half-configured instead of silently going keyless",
        );
      }
      apiKey = resolved;
    }
    const compat = createOpenAICompatModel({
      ...(apiKey === undefined ? {} : { apiKey }),
      // Host-direct transport (operator-chosen URL, not user input):
      // plain fetch, NOT the pinned safe-fetch pipeline — loopback model
      // servers (Ollama-local) sit behind the guards' private-IP refusal
      // by design. Hermetic tests inject deps.fetchImpl.
      ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
    });
    await compat.activate({
      events: { emit: () => {} },
      pluginName: "model-openai-compat",
      // #57: the operator-chosen baseURL host is the only host this direct
      // activation may contact (it bypasses the kernel grant path).
      network: {
        assertHostAllowed: (host: string) => {
          if (host !== new URL(oc.baseURL).hostname) {
            throw new Error(`model host "${host}" is not the configured baseURL host`);
          }
        },
      },
      config: {
        baseURL: oc.baseURL,
        modelId: oc.modelId,
        responseFormat: oc.responseFormat,
        schemaName: oc.schemaName,
        termsAcceptedAt: oc.termsAcceptedAt,
        sourcesEntry: oc.sourcesEntry,
      },
    } as unknown as Parameters<typeof compat.activate>[0]);

    // EXT-02 (issue #123): the answer-path model goes through the router, so
    // the two money rules are enforced at COMPOSITION and not merely available
    // inside a plugin nobody wired up. A paid provider without a dated
    // sources.md entry + verified pricing cannot reach a billable call, and a
    // per-call ceiling (when configured) bounds the worst case from the
    // request's token ceilings — never from an optimistic guess.
    const router = createModelRouter({
      providers: [
        {
          name: "openai-compat",
          provider: compat,
          paid: oc.paid,
          ...(oc.pricing === undefined ? {} : { pricing: oc.pricing }),
          ...(oc.paid
            ? { sourcesEntry: oc.sourcesEntry, termsAcceptedAt: oc.termsAcceptedAt }
            : {}),
        },
      ],
    });
    await router.activate({
      events: { emit: () => {} },
      pluginName: "model-router",
      config: {
        defaultProvider: "openai-compat",
        ...(oc.maxCostMicroUsd === undefined ? {} : { maxCostMicroUsd: oc.maxCostMicroUsd }),
      },
    } as unknown as Parameters<typeof router.activate>[0]);
    model = router as unknown as ModelProvider;
  }

  const runtimeOptions = {
    client,
    search,
    fetchPage,
    ...(extract === undefined ? {} : { extract }),
    ...(model === undefined ? {} : { model }),
    ...(config.budgetCaps === undefined ? {} : { budgetCaps: config.budgetCaps }),
    ...(embedder === undefined ? {} : { embedder }),
    // EXT-03 (issue #123): every synthesis call leaves an audit row. The
    // service is tenant-bound at write time from the runtime's own binding,
    // and the price comes from the config the router verified — so the logged
    // cost is the price the gate enforced, not a second guess. A free/loopback
    // provider has no pricing; its rows record zero cost and `estimated` usage
    // rather than omitting the call from the audit trail.
    ...(model === undefined
      ? {}
      : {
          onSynthesis: async (event: SynthesisAuditEvent) => {
            const log = new SynthesisCallLogService(client, event.tenantId);
            await log.record({
              tenantId: event.tenantId,
              ownerId: event.ownerId,
              provider: event.provider,
              model: event.model,
              estimated: event.estimated,
              inputTokens: event.inputTokens,
              outputTokens: event.outputTokens,
              priceInputPer1mMicroUsd:
                modelPricing === undefined ? 0 : usdPer1MToMicroUsd(modelPricing.inputPer1M),
              priceOutputPer1mMicroUsd:
                modelPricing === undefined ? 0 : usdPer1MToMicroUsd(modelPricing.outputPer1M),
              outcome: event.outcome,
              ...(event.failureKind === undefined
                ? {}
                : { failureKind: toSynthesisFailureKind(event.failureKind) }),
              ...(event.requestId === undefined ? {} : { requestId: event.requestId }),
              ...(event.answerId === undefined ? {} : { answerId: event.answerId }),
              at: event.at,
            });
          },
        }),
  };
  const runtime = await createRuntime(runtimeOptions);
  // Issue #120 (MT-07): in multi-tenant mode this process holds one runtime
  // per configured tenant, created lazily on first use. Everything expensive
  // (client, search, fetch, model, embedder) is shared; repositories and
  // ledgers are not.
  const memberships = new TenantMembershipDirectory(client);
  const runtimeResolver =
    config.tenants.length === 0
      ? undefined
      : await createRuntimeResolver({ ...runtimeOptions, tenantIds: config.tenants });

  // R-17: a real RS256/JWKS verifier when DO_SIFT_OIDC_* is configured. The
  // empty stub otherwise, so bearer tokens refuse and only the loopback dev
  // bypass works.
  const oidcVerifier: OidcVerifier =
    config.oidc === undefined
      ? new StaticOidcVerifier({})
      : new JwksOidcVerifier({
          issuer: config.oidc.issuer,
          audience: config.oidc.audience,
          jwksUrl: config.oidc.jwksUrl,
        });
  const ownerAuth = new AuthService(oidcVerifier, {
    allowlist: config.owners,
    devBypass: config.devBypass,
    ...(config.devOwner === undefined ? {} : { devOwner: config.devOwner }),
  });

  let auth: ResearchServerOptions["auth"] = ownerAuth;
  let runtimeFor: ResearchServerOptions["runtimeFor"];
  let roleFor: ResearchServerOptions["roleFor"];
  if (runtimeResolver !== undefined) {
    // The OIDC door is the only one that can name a tenant, so multi-tenant
    // mode replaces the allowlist door entirely (config.ts enforces that the
    // OIDC trio is present). Membership is checked per request before a
    // tenant's runtime is handed out: a verified token with a tenant claim is
    // still refused when the user is not a member of that tenant.
    const provider = createOidcAuthPlugin();
    provider.activate({
      pluginName: "auth-oidc",
      config: { verifier: oidcVerifier, tenantAllowlist: config.tenants },
      events: { emit: () => {} },
    } as unknown as Parameters<typeof provider.activate>[0]);
    auth = {
      authenticateOwner: async (request) => {
        const principal = await provider.authenticate(request);
        return { ownerId: principal.userId, via: "oidc", tenantId: principal.tenantId };
      },
    };
    // MT-12: the recorded role is policy, not a label. `roleFor` lets the
    // server refuse a viewer's research/answer request before a runtime is
    // resolved or budget is reserved; the admin surface keeps its own
    // owner-only check.
    roleFor = (principal) => memberships.roleOf(principal.tenantId, principal.userId);
    runtimeFor = async (principal) => {
      const scoped = await resolvePrincipalRuntime({
        resolver: runtimeResolver,
        membership: memberships,
        principal,
      });
      return {
        runResearch: (ownerId, question, onSource, signal) =>
          scoped.runResearch(ownerId, question, onSource, signal),
        ...(model === undefined
          ? {}
          : {
              answer: (ownerId: string, question: string, signal?: AbortSignal) =>
                scoped.answerResponse(ownerId, question, signal),
            }),
      };
    };
  }

  // Issues #168/#169: collections and comparison are metadata views over
  // rows the caller already owns. The repository is bound to the principal's
  // tenant and owner id; the server passes only the authenticated owner id.
  type CollectionsPrincipal = Parameters<NonNullable<ResearchServerOptions["collectionsFor"]>>[0];
  function collectionsFor(principal: CollectionsPrincipal): Promise<CollectionsHandlers> {
    const repo = new CollectionsRepository(client, principal.userId, principal.tenantId);
    return Promise.resolve({
      list: (ownerId, options) => repo.list(options),
      page: (ownerId, options) => repo.page(options),
      create: (ownerId, input) => repo.create(input.title, input.description),
      get: async (ownerId, id) => {
        const collection = await repo.get(id);
        if (collection === undefined) return undefined;
        const [items, notes, totalItems] = await Promise.all([
          repo.items(id),
          repo.notes(id),
          repo.countItems(id),
        ]);
        return {
          collection,
          items: items.map((item) => ({
            kind: item.itemKind,
            id: item.itemId,
            addedAt: item.addedAt,
          })),
          totalItems,
          notes,
        };
      },
      items: async (ownerId, id, options) => {
        const collection = await repo.get(id);
        if (collection === undefined) return undefined;
        const after =
          options.cursor === undefined
            ? undefined
            : {
                addedAt: options.cursor.addedAt,
                itemKind: options.cursor.kind,
                itemId: options.cursor.id,
              };
        const [page, totalItems] = await Promise.all([
          repo.itemsPage(id, options.limit, after),
          repo.countItems(id),
        ]);
        return {
          items: page.items.map((item) => ({
            kind: item.itemKind,
            id: item.itemId,
            addedAt: item.addedAt,
          })),
          totalItems,
          hasMore: page.hasMore,
        };
      },
      update: (ownerId, id, changes) => {
        const next: { title?: string; description?: string } = {};
        if (changes.title !== undefined) next.title = changes.title;
        if (changes.description !== undefined) next.description = changes.description;
        return repo.update(id, next);
      },
      archive: (ownerId, id) => repo.archive(id),
      addItem: (ownerId, id, kind, itemId) => repo.addItem(id, kind, itemId),
      removeItem: (ownerId, id, kind, itemId) => repo.removeItem(id, kind, itemId),
      addNote: (ownerId, id, body) => repo.addNote(id, body),
      notes: (ownerId, id) => repo.notes(id),
      deleteNote: (ownerId, id, noteId) => repo.deleteNote(noteId),
    });
  }
  function compareFor(principal: CollectionsPrincipal): Promise<CompareHandlers> {
    const repos = new Repositories(client, principal.tenantId);
    return Promise.resolve({
      sources: (ownerId, ids) => repos.passages.compareSources(ownerId, ids),
    });
  }

  // Plan 048: reports assembled from stored rows. Both handlers are bound to
  // the authenticated principal, and the server passes only owner-scoped ids.
  function reportFor(principal: CollectionsPrincipal): Promise<StoredReportHandlers> {
    const repos = new Repositories(client, principal.tenantId);
    const collections = new CollectionsRepository(client, principal.userId, principal.tenantId);
    return Promise.resolve({
      fromAnswer: async (ownerId: string, answerId: string) => {
        const input = await repos.answers.reportInput(ownerId, answerId);
        if (input === undefined) return undefined;
        return buildAnswerReport({
          question: input.question,
          createdAt: input.createdAt,
          blocks: input.blocks.map((block) => ({
            kind: block.kind,
            text: block.text,
            citations: block.citations,
            ...(block.unresolved === true ? { unresolved: true } : {}),
          })),
          sources: input.sources.map((source) => ({
            id: source.evidenceId,
            url: source.url,
            ...(source.title === undefined ? {} : { title: source.title }),
            ...(source.publishedAt === undefined ? {} : { publishedAt: source.publishedAt }),
            fetchedAt: source.retrievedAt,
            ...(source.contentHash === undefined ? {} : { contentHash: source.contentHash }),
          })),
        });
      },
      fromCollection: async (ownerId: string, collectionId: string) => {
        const collection = await collections.get(collectionId);
        if (collection === undefined) return undefined;
        const [items, notes] = await Promise.all([
          collections.itemsUpTo(collectionId, MAX_COLLECTION_REPORT_ATTACHMENTS + 1),
          collections.notes(collectionId),
        ]);
        assertCollectionReportSize(items.length);
        return buildCollectionReport({
          title: collection.title,
          description: collection.description,
          createdAt: collection.createdAt,
          // An item attached before the metadata snapshot existed is omitted;
          // the report never invents a URL or retrieval time.
          sources: items.flatMap((item) => {
            if (item.evidenceUrl === undefined || item.evidenceFetchedAt === undefined) return [];
            return [
              {
                id: item.itemId,
                url: item.evidenceUrl,
                ...(item.evidenceTitle === undefined ? {} : { title: item.evidenceTitle }),
                fetchedAt: item.evidenceFetchedAt,
              },
            ];
          }),
          annotations: notes.map((note) => ({
            id: note.id,
            body: note.body,
            createdAt: note.createdAt,
          })),
        });
      },
    });
  }

  // #67: owner-authenticated Prometheus text at GET /metrics.
  const metrics = new MetricsRegistry();
  const server = createResearchServer({
    auth,
    metrics,
    ...(runtimeFor === undefined ? {} : { runtimeFor }),
    ...(roleFor === undefined ? {} : { roleFor }),
    collectionsFor,
    compareFor,
    reportFor,
    // MT-13: read-only views of the caller's own corpus. Repositories are
    // bound to the principal's tenant, and the server passes only the
    // authenticated owner id, so the tenant and owner are never caller input.
    ...(runtimeResolver === undefined
      ? {}
      : {
          readFor: (principal: {
            tenantId: string;
            userId: string;
          }): Promise<{
            evidence(
              ownerId: string,
              limit: number,
              before?: { at: string; id: string },
            ): Promise<
              Array<{ id: string; url: string; title?: string | undefined; fetchedAt: string }>
            >;
            answers(
              ownerId: string,
              limit: number,
              before?: { at: string; id: string },
            ): Promise<
              Array<{ id: string; question: string; evidenceOnly: boolean; createdAt: string }>
            >;
          }> => {
            const repos = new Repositories(client, principal.tenantId);
            return Promise.resolve({
              evidence: async (ownerId, limit, before) =>
                (await repos.documents.listPage(ownerId, limit, before)).map((row) => ({
                  id: row.id,
                  url: row.canonicalUrl,
                  ...(row.title === undefined ? {} : { title: row.title }),
                  fetchedAt: row.fetchedAt,
                })),
              answers: (ownerId, limit, before) => repos.answers.list(ownerId, limit, before),
            });
          },
        }),
    // MT-09: membership administration exists only where memberships are the
    // authority (multi-tenant mode). It authorizes by the stored role and
    // always acts on the caller's own tenant.
    ...(runtimeResolver === undefined
      ? {}
      : {
          membershipAdmin: {
            roleOf: (tenantId: string, userId: string) => memberships.roleOf(tenantId, userId),
            list: (tenantId: string) => memberships.members(tenantId),
            upsert: (tenantId: string, userId: string, role: TenantRole, actorUserId: string) =>
              memberships.add(tenantId, userId, role, actorUserId),
            remove: (tenantId: string, userId: string, actorUserId: string) =>
              memberships.remove(tenantId, userId, actorUserId),
            changes: (tenantId: string) => memberships.changes(tenantId),
          },
        }),
    runResearch: (ownerId, question, onSource, signal): Promise<ResearchRunOutcome> =>
      runtime.runResearch(ownerId, question, onSource, signal),
    // OPS-09: readiness is a dependency probe, while /healthz remains a
    // constant liveness signal. The probe is deliberately storage-only: it
    // does not call providers or expose owner/evidence data.
    readiness: async () => {
      await client.execute("SELECT 1");
      return true;
    },
    // Operational receipts contain only bounded request metadata. Never add
    // auth headers, request bodies, prompts, or provider/model payloads here.
    onEvent: (event) => {
      console.log(JSON.stringify({ component: "do-sift", ...event }));
    },
    ...(model === undefined
      ? {}
      : {
          answer: (ownerId: string, question: string, signal?: AbortSignal) =>
            runtime.answerResponse(ownerId, question, signal),
        }),
  });

  const port = await listen(server, config.host, deps.port ?? config.port);

  return {
    config,
    server,
    runtime,
    repositories,
    client,
    port,
    async close() {
      // #62: stop accepting, drain briefly, then force-close idle SSE sockets
      // that would otherwise keep server.close() pending forever.
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      const forced = setTimeout(() => server.closeAllConnections(), 2_000);
      forced.unref();
      await closed;
      clearTimeout(forced);
      await client.close();
    },
  };
}

export async function main(env: Record<string, string | undefined> = process.env): Promise<void> {
  const config = parseEnvConfig(env);
  const app = await composeApp(config);

  console.log(`do-sift listening on http://${config.host}:${app.port}`);
  console.log(
    `  db: ${config.dbUrl} (migrations: ${config.migrationsDir}); owners: ${config.owners.length} allowlisted; dev bypass: ${config.devBypass ? "ON (loopback-only)" : "off"}`,
  );
  console.log(
    `  tenants: ${config.tenants.length === 0 ? "single-tenant (owner allowlist)" : `${config.tenants.length} (${config.tenants.join(", ")}) — membership enforced per request`}`,
  );
  const providersLabel = config.searchProviders.join("+");
  const compositionLabel =
    config.searchProviders.length > 1 ? `merged/${providersLabel}` : providersLabel;
  const searchLabel =
    config.searchProviders[0] === "fixture"
      ? "fixture (synthetic, dev only)"
      : `${compositionLabel} (live — result metadata CC BY-SA (wikipedia) / CC BY-NC-SA (marginalia), attribution preserved; fetch allowlist: ${config.fetchAllowlist.length > 0 ? config.fetchAllowlist.join(",") : "default posture"})`;
  console.log(
    `  search: ${searchLabel} | model: ${modelLabel(config)} | embedder: ${config.embedder ?? "keyword-only"}`,
  );
  console.log(
    config.budgetCaps === undefined
      ? config.modelProvider === "openai-compat"
        ? "  budget: no daily caps configured (free provider; usage reconciles actuals per answer)"
        : "  budget: no daily caps configured (fixture/live-search mode makes no billable calls)"
      : `  budget: per-owner UTC-day caps inputTokens=${config.budgetCaps.maxInputTokens}, outputTokens=${config.budgetCaps.maxOutputTokens}, searchCalls=${config.budgetCaps.maxSearchCalls}, fetches=${config.budgetCaps.maxFetches}`,
  );

  const shutdown = (): void => {
    // #62: hard exit so a stuck provider or socket can never hang SIGINT/SIGTERM
    const hardExit = setTimeout(() => process.exit(1), 10_000);
    hardExit.unref();
    void app.close().then(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
