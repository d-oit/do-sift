/**
 * OPS-05 (plan 005-007): env → typed config for the packaged entrypoint.
 * Pure and fail-closed: every missing-but-required or ambiguous value
 * throws with the offending variable named — a service that would silently
 * do nothing must refuse to start instead.
 *
 * Honesty rules encoded here:
 * - Fixture providers are opt-in labels, never defaults; live search needs
 *   its sources.md entry (SRC-02 gate) and a live model needs its terms
 *   pair (DO_SIFT_MODEL_TERMS_ACCEPTED_AT + DO_SIFT_MODEL_SOURCES_ENTRY —
 *   paid use additionally needs the router terms gate + INV-003 grant).
 * - Remote DB URLs refuse: the Turso path runs through the storage
 *   plugin's kernel-mediated secret resolution, which the bare entrypoint
 *   does not replace (docs/deployment.md).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isLoopbackAddress } from "@do-sift/auth";
import type { DailyCaps } from "@do-sift/storage";

export type SearchProviderChoice = "fixture" | "wikipedia" | "marginalia";
export type ModelProviderChoice = "fixture" | "openai-compat";
export type EmbedderChoice = "fastembed";
export type ModelResponseFormat = "strict" | "best-effort" | "json";

export interface OpenAICompatModelEnv {
  baseURL: string;
  modelId: string;
  /**
   * NAME of the env var holding the provider key (never the key itself —
   * same posture as DO_SIFT_DB_AUTH_TOKEN_SECRET). Undefined = keyless
   * (Ollama-class loopback servers). When named, the entrypoint resolves
   * it at startup and refuses to start if it is missing or empty.
   */
  apiKeySecret?: string | undefined;
  /**
   * Kill-switch for key sending (default true): "if a key exists, use it"
   * unless the operator sets this to "0"/"false", which forces keyless
   * operation even when apiKeySecret is configured.
   */
  useApiKey: boolean;
  responseFormat: ModelResponseFormat;
  schemaName: string;
  /** Dated sources.md gate, mirrored into the plugin activation terms. */
  termsAcceptedAt: string;
  sourcesEntry: string;
  /**
   * EXT-02 (issue #123): true when this provider is billable. The router
   * refuses a paid provider without verified pricing and a dated sources.md
   * entry, so `paid` is what turns the deployment's price opt-in into a hard
   * requirement rather than an honour system.
   */
  paid: boolean;
  /**
   * EXT-02: verified price per 1M tokens, in USD. Required when `paid`; absent
   * for free/loopback providers (the router treats unpriced as free).
   */
  pricing?: { inputPer1M: number; outputPer1M: number } | undefined;
  /**
   * EXT-02: per-call worst-case ceiling in micro-USD (0/absent = no ceiling).
   * Computed by the router from the request's token ceilings × verified price.
   */
  maxCostMicroUsd?: number | undefined;
}

export interface AppConfig {
  dbUrl: string;
  migrationsDir: string;
  host: string;
  port: number;
  owners: string[];
  /** Multi-tenant mode (issue #120): tenants this process serves. Empty =
   * the single-tenant owner-allowlist deployment. Non-empty requires the
   * OIDC trio and forbids the dev bypass (there is no tenant claim to use). */
  tenants: string[];
  devBypass: boolean;
  devOwner?: string | undefined;
  /** SRC-16: one or more live/fixture search providers, in priority order
   * (primary first). A single value parses as a one-element list. */
  searchProviders: SearchProviderChoice[];
  /**
   * EXT-01: NAME of the secret holding a Marginalia API key. Unset = the
   * verified keyless legacy path (the supported default; Marginalia's
   * personal-key programme is closed, plans/sources.md).
   */
  searchApiKeySecret?: string | undefined;
  /** Unset → the answer surface stays unwired: /api/answer answers 501. */
  modelProvider?: ModelProviderChoice | undefined;
  /** Set iff modelProvider is "openai-compat" (fail-closed parsing below). */
  modelOpenAI?: OpenAICompatModelEnv | undefined;
  /**
   * Per-owner UTC-day caps for the usage ledger. All four are set together;
   * required when the model is paid so spend is bounded across a day.
   */
  budgetCaps?: DailyCaps | undefined;
  /** Unset → keyword-only bm25 on both research and answer retrieval. */
  embedder?: EmbedderChoice | undefined;
  /** Exhaustive when non-empty (site-access policy semantics). */
  fetchAllowlist: string[];
  /** R-17: set iff all three DO_SIFT_OIDC_* variables are set. Unset → the
   * stub verifier refuses every bearer token. */
  oidc?: OidcEnvConfig | undefined;
}

export interface OidcEnvConfig {
  issuer: string;
  audience: string;
  jwksUrl: string;
}

function splitList(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function parseBool(name: string, raw: string | undefined): boolean {
  if (raw === undefined || raw === "") return false;
  if (raw === "1" || raw === "true") return true;
  if (raw === "0" || raw === "false") return false;
  throw new Error(`${name} must be "1", "true", "0", or "false" (got "${raw}")`);
}

function isRemoteUrl(url: string): boolean {
  return url !== ":memory:" && !url.startsWith("file:");
}

function parseDailyCapValue(name: string, raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer (per-owner UTC-day cap)`);
  }
  return value;
}

function parseDailyBudgetCaps(
  env: Record<string, string | undefined>,
  paidModel: boolean,
): DailyCaps | undefined {
  const maxInputTokens = parseDailyCapValue(
    "DO_SIFT_DAILY_MAX_INPUT_TOKENS",
    env.DO_SIFT_DAILY_MAX_INPUT_TOKENS,
  );
  const maxOutputTokens = parseDailyCapValue(
    "DO_SIFT_DAILY_MAX_OUTPUT_TOKENS",
    env.DO_SIFT_DAILY_MAX_OUTPUT_TOKENS,
  );
  const maxSearchCalls = parseDailyCapValue(
    "DO_SIFT_DAILY_MAX_SEARCH_CALLS",
    env.DO_SIFT_DAILY_MAX_SEARCH_CALLS,
  );
  const maxFetches = parseDailyCapValue("DO_SIFT_DAILY_MAX_FETCHES", env.DO_SIFT_DAILY_MAX_FETCHES);

  if (
    maxInputTokens === undefined ||
    maxOutputTokens === undefined ||
    maxSearchCalls === undefined ||
    maxFetches === undefined
  ) {
    const missing: string[] = [];
    if (maxInputTokens === undefined) missing.push("DO_SIFT_DAILY_MAX_INPUT_TOKENS");
    if (maxOutputTokens === undefined) missing.push("DO_SIFT_DAILY_MAX_OUTPUT_TOKENS");
    if (maxSearchCalls === undefined) missing.push("DO_SIFT_DAILY_MAX_SEARCH_CALLS");
    if (maxFetches === undefined) missing.push("DO_SIFT_DAILY_MAX_FETCHES");
    if (missing.length === 4 && !paidModel) return undefined;
    const prefix = paidModel
      ? "DO_SIFT_MODEL_PAID=1 requires all daily budget caps"
      : "daily budget caps must be set together";
    throw new Error(`${prefix}; missing: ${missing.join(", ")}`);
  }
  return { maxInputTokens, maxOutputTokens, maxSearchCalls, maxFetches };
}

export function parseEnvConfig(env: Record<string, string | undefined>): AppConfig {
  const owners = splitList(env.DO_SIFT_OWNERS);
  const tenants = splitList(env.DO_SIFT_TENANTS);
  if (owners.length === 0 && tenants.length === 0) {
    throw new Error(
      "DO_SIFT_OWNERS must list at least one owner id (comma-separated) unless DO_SIFT_TENANTS configures multi-tenant mode: an empty allowlist could never authenticate anyone",
    );
  }
  if (new Set(tenants).size !== tenants.length) {
    throw new Error(`DO_SIFT_TENANTS lists duplicate tenants (got "${env.DO_SIFT_TENANTS ?? ""}")`);
  }
  for (const tenant of tenants) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(tenant) || tenant.length > 64) {
      throw new Error(
        `DO_SIFT_TENANTS entries must be 1-64 characters of [A-Za-z0-9._-], starting alphanumeric (got "${tenant}")`,
      );
    }
  }

  const searchRaw = env.DO_SIFT_SEARCH_PROVIDER;
  if (searchRaw === undefined || searchRaw === "") {
    throw new Error(
      "DO_SIFT_SEARCH_PROVIDER is required ('fixture', 'wikipedia', or 'marginalia' — comma-separated lists compose a merged provider, SRC-16) — refusing to start an idle research surface",
    );
  }
  const ALLOWED_SEARCH = new Set(["fixture", "wikipedia", "marginalia"]);
  const searchProviders = searchRaw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  if (searchProviders.length === 0) {
    throw new Error(`DO_SIFT_SEARCH_PROVIDER lists no providers (got "${searchRaw}")`);
  }
  for (const choice of searchProviders) {
    if (!ALLOWED_SEARCH.has(choice)) {
      throw new Error(
        `DO_SIFT_SEARCH_PROVIDER entries must be "fixture", "wikipedia", or "marginalia" (got "${choice}"); live adapters require a dated plans/sources.md entry (SRC-02 gate)`,
      );
    }
  }
  if (new Set(searchProviders).size !== searchProviders.length) {
    throw new Error(
      `DO_SIFT_SEARCH_PROVIDER lists duplicate providers (got "${searchRaw}") — a merged provider needs distinct sources`,
    );
  }
  if (searchProviders.includes("fixture") && searchProviders.length > 1) {
    throw new Error(
      `DO_SIFT_SEARCH_PROVIDER cannot mix "fixture" with live providers (got "${searchRaw}")`,
    );
  }

  const modelRaw = env.DO_SIFT_MODEL_PROVIDER;
  if (
    modelRaw !== undefined &&
    modelRaw !== "" &&
    modelRaw !== "fixture" &&
    modelRaw !== "openai-compat"
  ) {
    throw new Error(
      `DO_SIFT_MODEL_PROVIDER must be "fixture", "openai-compat", or unset (got "${modelRaw}"); unset = /api/answer answers 501; "openai-compat" needs DO_SIFT_MODEL_BASE_URL + DO_SIFT_MODEL_ID + the terms pair, with an optional key via DO_SIFT_MODEL_API_KEY_SECRET (paid use additionally needs the router terms gate + INV-003 grant)`,
    );
  }

  let modelOpenAI: OpenAICompatModelEnv | undefined;
  if (modelRaw === "openai-compat") {
    const baseURL = env.DO_SIFT_MODEL_BASE_URL ?? "";
    const modelId = env.DO_SIFT_MODEL_ID ?? "";
    const termsAcceptedAt = env.DO_SIFT_MODEL_TERMS_ACCEPTED_AT ?? "";
    const sourcesEntry = env.DO_SIFT_MODEL_SOURCES_ENTRY ?? "";
    if (baseURL.trim() === "") {
      throw new Error(
        "DO_SIFT_MODEL_BASE_URL is required with DO_SIFT_MODEL_PROVIDER=openai-compat (e.g. http://localhost:11434/v1 for Ollama-local, https://api.groq.com/openai/v1 for Groq)",
      );
    }
    if (modelId.trim() === "") {
      throw new Error(
        "DO_SIFT_MODEL_ID is required with DO_SIFT_MODEL_PROVIDER=openai-compat (the provider model id, e.g. gpt-oss-20b)",
      );
    }
    if (!/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?$/u.test(termsAcceptedAt)) {
      throw new Error(
        "DO_SIFT_MODEL_TERMS_ACCEPTED_AT must record the date the provider terms were checked (mirrored into the plugin activation gate; see plans/sources.md)",
      );
    }
    if (sourcesEntry.trim() === "") {
      throw new Error(
        "DO_SIFT_MODEL_SOURCES_ENTRY must name the plans/sources.md entry that clears this provider (mirrored into the plugin activation gate)",
      );
    }
    // Live model activation gate check (unless DO_SIFT_BYPASS_LIVE_EVAL_GATE=1 in dev/test)
    if (env.DO_SIFT_BYPASS_LIVE_EVAL_GATE !== "1" && env.DO_SIFT_BYPASS_LIVE_EVAL_GATE !== "true") {
      const qualDir = join(process.cwd(), "evals", "quality");
      let foundPassing = false;
      if (existsSync(qualDir)) {
        for (const file of readdirSync(qualDir)) {
          if (file.startsWith("live-run-") && file.endsWith(".json")) {
            try {
              const content = readFileSync(join(qualDir, file), "utf8");
              const parsed = JSON.parse(content) as {
                passed?: boolean;
                providerMetadata?: { provider?: string; modelId?: string };
              };
              if (
                parsed.passed === true &&
                parsed.providerMetadata?.provider === "openai-compat" &&
                parsed.providerMetadata?.modelId === modelId.trim()
              ) {
                foundPassing = true;
                break;
              }
            } catch {
              // ignore malformed run files
            }
          }
        }
      }
      if (!foundPassing) {
        throw new Error(
          `activation refused: model provider "openai-compat" with modelId "${modelId.trim()}" has no passing live evaluation run artifact in evals/quality/ (run npm run eval:live first)`,
        );
      }
    }
    const responseFormatRaw = env.DO_SIFT_MODEL_RESPONSE_FORMAT ?? "strict";
    if (
      responseFormatRaw !== "strict" &&
      responseFormatRaw !== "best-effort" &&
      responseFormatRaw !== "json"
    ) {
      throw new Error(
        `DO_SIFT_MODEL_RESPONSE_FORMAT must be "strict", "best-effort", or "json" (got "${responseFormatRaw}")`,
      );
    }
    const apiKeySecretRaw = env.DO_SIFT_MODEL_API_KEY_SECRET ?? "";
    // EXT-02 (issue #123): price opt-in. `paid` is an explicit operator
    // assertion, and a paid provider must also carry verified pricing and a
    // per-call ceiling — otherwise the router's refusal (or an unbounded
    // bill) is the thing that discovers the omission at runtime. The env var
    // names are read as numbers, never as free text, and a bad value refuses
    // startup rather than defaulting to "free".
    const paid = parseBool("DO_SIFT_MODEL_PAID", env.DO_SIFT_MODEL_PAID);
    let pricing: { inputPer1M: number; outputPer1M: number } | undefined;
    let maxCostMicroUsd: number | undefined;
    if (paid) {
      const inputRaw = env.DO_SIFT_MODEL_PRICE_INPUT_PER_1M ?? "";
      const outputRaw = env.DO_SIFT_MODEL_PRICE_OUTPUT_PER_1M ?? "";
      const inputPer1M = Number(inputRaw);
      const outputPer1M = Number(outputRaw);
      if (inputRaw.trim() === "" || outputRaw.trim() === "") {
        throw new Error(
          "DO_SIFT_MODEL_PAID=1 requires DO_SIFT_MODEL_PRICE_INPUT_PER_1M and DO_SIFT_MODEL_PRICE_OUTPUT_PER_1M (USD per 1M tokens, from the provider's dated plans/sources.md entry) — a billable provider must never be priced by guess",
        );
      }
      if (
        !Number.isFinite(inputPer1M) ||
        !Number.isFinite(outputPer1M) ||
        inputPer1M < 0 ||
        outputPer1M < 0
      ) {
        throw new Error(
          "DO_SIFT_MODEL_PRICE_INPUT_PER_1M and DO_SIFT_MODEL_PRICE_OUTPUT_PER_1M must be non-negative numbers (USD per 1M tokens)",
        );
      }
      pricing = { inputPer1M, outputPer1M };
      const ceilingRaw = env.DO_SIFT_MODEL_MAX_COST_MICRO_USD ?? "";
      if (ceilingRaw.trim() !== "") {
        const parsed = Number(ceilingRaw);
        if (!Number.isInteger(parsed) || parsed < 0) {
          throw new Error(
            "DO_SIFT_MODEL_MAX_COST_MICRO_USD must be a non-negative integer (micro-USD per call)",
          );
        }
        maxCostMicroUsd = parsed;
      }
    }
    // CodeQL clear-text-logging hygiene: this var's name marks its value
    // as sensitive, so the refusal below must NOT echo the value the way
    // parseBool does for ordinary flags — name the variable, never the value.
    const useApiKeyRaw = env.DO_SIFT_MODEL_USE_API_KEY ?? "";
    let useApiKey = true;
    if (useApiKeyRaw !== "") {
      if (useApiKeyRaw === "1" || useApiKeyRaw === "true") useApiKey = true;
      else if (useApiKeyRaw === "0" || useApiKeyRaw === "false") useApiKey = false;
      else {
        throw new Error(
          'DO_SIFT_MODEL_USE_API_KEY must be "1", "true", "0", or "false" to switch key sending',
        );
      }
    }
    const init: OpenAICompatModelEnv = {
      baseURL: baseURL.trim(),
      modelId: modelId.trim(),
      useApiKey,
      responseFormat: responseFormatRaw,
      schemaName:
        env.DO_SIFT_MODEL_SCHEMA_NAME?.trim() === "" || env.DO_SIFT_MODEL_SCHEMA_NAME === undefined
          ? "grounded_answer"
          : env.DO_SIFT_MODEL_SCHEMA_NAME.trim(),
      termsAcceptedAt,
      sourcesEntry: sourcesEntry.trim(),
      paid,
      ...(pricing === undefined ? {} : { pricing }),
      ...(maxCostMicroUsd === undefined ? {} : { maxCostMicroUsd }),
    };
    if (apiKeySecretRaw.trim() !== "") init.apiKeySecret = apiKeySecretRaw.trim();
    modelOpenAI = init;
  }

  const budgetCaps = parseDailyBudgetCaps(env, modelOpenAI?.paid === true);

  const embedderRaw = env.DO_SIFT_EMBEDDER;
  if (embedderRaw !== undefined && embedderRaw !== "" && embedderRaw !== "fastembed") {
    throw new Error(
      `DO_SIFT_EMBEDDER must be "fastembed" or unset (got "${embedderRaw}"); unset = keyword-only bm25`,
    );
  }

  const dbUrl = env.DO_SIFT_DB_URL ?? "file:do-sift.db";
  if (isRemoteUrl(dbUrl)) {
    throw new Error(
      `DO_SIFT_DB_URL with a remote URL is not wired into the app entrypoint yet: the Turso path runs through the storage plugin + kernel secret service (docs/deployment.md); use a local file: URL (or :memory: for tests), got "${dbUrl}"`,
    );
  }

  const devBypass = parseBool("DO_SIFT_DEV_BYPASS", env.DO_SIFT_DEV_BYPASS);
  const devOwner = env.DO_SIFT_DEV_OWNER;
  const host = env.DO_SIFT_HOST ?? "127.0.0.1";
  if (devBypass && !isLoopbackAddress(host)) {
    throw new Error(
      "DO_SIFT_DEV_BYPASS requires a literal loopback DO_SIFT_HOST; a reverse proxy must keep the upstream loopback-only",
    );
  }
  if (devBypass && (devOwner === undefined || devOwner === "")) {
    throw new Error(
      "DO_SIFT_DEV_BYPASS=1 requires DO_SIFT_DEV_OWNER (the owner the bypass acts as)",
    );
  }
  if (devOwner !== undefined && devOwner !== "" && !owners.includes(devOwner)) {
    throw new Error("DO_SIFT_DEV_OWNER must be in the DO_SIFT_OWNERS allowlist");
  }

  const oidcRaw = {
    issuer: env.DO_SIFT_OIDC_ISSUER ?? "",
    audience: env.DO_SIFT_OIDC_AUDIENCE ?? "",
    jwksUrl: env.DO_SIFT_OIDC_JWKS_URL ?? "",
  };
  const oidcSet = [oidcRaw.issuer, oidcRaw.audience, oidcRaw.jwksUrl].filter((v) => v !== "");
  if (oidcSet.length !== 0 && oidcSet.length !== 3) {
    throw new Error(
      "DO_SIFT_OIDC_ISSUER, DO_SIFT_OIDC_AUDIENCE and DO_SIFT_OIDC_JWKS_URL must be set together",
    );
  }
  if (oidcSet.length === 3 && !oidcRaw.jwksUrl.startsWith("https://")) {
    throw new Error("DO_SIFT_OIDC_JWKS_URL must be an https URL");
  }
  if (tenants.length > 0 && oidcSet.length !== 3) {
    throw new Error(
      "DO_SIFT_TENANTS requires the DO_SIFT_OIDC_ISSUER/AUDIENCE/JWKS_URL trio: a shared instance must authenticate per-tenant principals, not the single-owner allowlist",
    );
  }
  if (tenants.length > 0 && devBypass) {
    throw new Error(
      "DO_SIFT_DEV_BYPASS cannot be combined with DO_SIFT_TENANTS: the dev bypass has no tenant claim to route on",
    );
  }

  const portRaw = env.DO_SIFT_PORT;
  let port = 8080;
  if (portRaw !== undefined && portRaw !== "") {
    port = Number(portRaw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`DO_SIFT_PORT must be an integer in 1..65535 (got "${portRaw}")`);
    }
  }

  return {
    dbUrl,
    migrationsDir: env.DO_SIFT_DB_MIGRATIONS_DIR ?? "migrations",
    host,
    port,
    owners,
    tenants,
    devBypass,
    ...(devBypass && devOwner !== undefined && devOwner !== "" ? { devOwner } : {}),
    searchProviders: searchProviders as SearchProviderChoice[],
    ...(env.DO_SIFT_SEARCH_API_KEY_SECRET !== undefined &&
    env.DO_SIFT_SEARCH_API_KEY_SECRET.trim() !== ""
      ? { searchApiKeySecret: env.DO_SIFT_SEARCH_API_KEY_SECRET.trim() }
      : {}),
    ...(modelRaw === "fixture" ? { modelProvider: "fixture" as const } : {}),
    ...(modelRaw === "openai-compat" && modelOpenAI !== undefined
      ? { modelProvider: "openai-compat" as const, modelOpenAI }
      : {}),
    ...(budgetCaps === undefined ? {} : { budgetCaps }),
    ...(embedderRaw === "fastembed" ? { embedder: "fastembed" as const } : {}),
    fetchAllowlist: splitList(env.DO_SIFT_FETCH_ALLOWLIST),
    ...(oidcSet.length === 3 ? { oidc: oidcRaw } : {}),
  };
}
