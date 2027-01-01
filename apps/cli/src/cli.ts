/**
 * Owner/evidence and maintenance CLI.
 * It lists owners, summarises one day's usage, lists evidence, exports evidence,
 * lists/shows research runs, and manages owner-scoped retention lifecycle.
 * Every data command requires an explicit --owner, so ownership scoping is never implicit.
 */
import type { Client } from "@libsql/client";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
  DEFAULT_TENANT_ID,
  MIN_MEMBER_CHANGE_RETENTION_DAYS,
  CollectionsRepository,
  Repositories,
  backupToFile,
  executeOwnerRetention,
  parseIsoTimestamp,
  pruneMemberChangeLog,
  validateCutoffIso,
} from "@do-sift/storage";
import {
  MAX_COLLECTION_REPORT_ATTACHMENTS,
  REPORT_FORMATS,
  REPORT_SCHEMA_VERSION,
  assertCollectionReportSize,
  buildAnswerReport,
  buildCollectionReport,
  isReportFormat,
  renderReport,
  type ReportFormat,
  type ResearchReport,
} from "@do-sift/contracts";
import type { ResearchDiffDocRef, ResearchDiffRunInput } from "@do-sift/server";

export interface CliDeps {
  client: Client;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Writes a new file; must fail if the path already exists. */
  writeNewFile?: (path: string, content: string) => Promise<void>;
  /** Optional now provider for testing time semantics. */
  now?: Date;
  /** Database URL; lets backup commands refuse remote URLs when known. */
  dbUrl?: string;
}

const USAGE = `usage: do-sift-cli <command> [options]

  backup create --out <new-file.db>
  owners list [--tenant <id>]
  usage show --owner <id> --day <YYYY-MM-DD> [--tenant <id>]
  evidence list --owner <id> [--limit <n>] [--tenant <id>]
  evidence export --owner <id> --out <new-file.json> [--tenant <id>]
  research list --owner <id> [--limit <n>] [--since <YYYY-MM-DD|ISO>] [--until <YYYY-MM-DD|ISO>] [--status <completed|failed|pending|degraded>] [--show-question] [--format <table|json>] [--tenant <id>]
  research show --owner <id> --request <id> [--show-question] [--out <new-file.json>] [--tenant <id>]
  research diff --owner <id> --from <request-id> --to <request-id> [--format <table|json>] [--out <new-file.json>] [--tenant <id>]
  analytics summarize --in <eval-results.json> [--format <table|json>] [--out <new-file.json>]
  report answer --owner <id> --answer <id> [--format <json|markdown|html|bibtex>] [--include-question] [--out <new-file>] [--checksum] [--manifest] [--tenant <id>]
  report collection --owner <id> --collection <id> [--format <json|markdown|html|bibtex>] [--include-annotations] [--out <new-file>] [--checksum] [--manifest] [--tenant <id>]
  report verify --in <report-file> [--sidecar <sha256-file>] [--manifest] [--manifest-file <json-file>]
  collections backfill --owner <id> [--collection <id>] [--dry-run] [--tenant <id>]
  retention prune --owner <id> (--retention-days <n> | --cutoff <ISO|YYYY-MM-DD>) [--dry-run] [--confirm] [--out <new-file.json>] [--backup <new-file.db>] [--tenant <id>] [--prune-collections]
  retention prune-changes --tenant <id> (--retention-days <n> | --cutoff <ISO|YYYY-MM-DD>) [--dry-run] [--confirm] [--out <new-file.json>]

A confirmed retention prune takes a pre-maintenance snapshot before deleting
rows: to --backup <new-file.db> when given, or beside a local database file as
<db-file>.pre-retention-<UTC timestamp>.db. If the snapshot fails, no rows are
pruned. Dry-run takes no snapshot and rejects --backup.

Every data command takes --tenant (default: "${DEFAULT_TENANT_ID}") and scopes
its queries by tenant_id as well as owner_id, so one tenant's owner id never
reaches another tenant's rows (plan 035).

Date-only bounds and cutoffs use UTC; --until YYYY-MM-DD includes that whole
UTC day. Date-times require Z or a numeric ±HH:MM offset; timezone-less
date-times are rejected. Fractional seconds are limited to milliseconds.
Date-time form: YYYY-MM-DDTHH:mm:ss[.S|.SS|.SSS]Z or
YYYY-MM-DDTHH:mm:ss[.S|.SS|.SSS]±HH:MM.
Seconds must be 00–59; leap-second timestamps are rejected.

research diff compares two stored search runs offline (zero network, zero
model calls, no storage mutation) by canonical URL and distinct content-hash
sets, grouping sources as added, absent-from-second-run (never "deleted"),
changed, unchanged, and unknown (missing or ambiguous hashes — never
guessed). Run status is reported separately and incomplete runs are flagged,
so an empty group cannot imply a source was deleted. JSON output carries a
schema version, fixed key order, and URL-sorted groups: identical inputs
always produce identical bytes. Questions are never emitted.
`;

const BOOLEAN_FLAGS = new Set([
  "show-question",
  "include-question",
  "include-annotations",
  "checksum",
  "manifest",
  "dry-run",
  "confirm",
  "prune-collections",
]);

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function writeChecksumSidecar(
  write: (path: string, content: string) => Promise<void>,
  out: string,
  body: string,
): Promise<void> {
  await write(`${out}.sha256`, `${sha256Hex(body)}  ${basename(out)}\n`);
}

interface ReportManifest {
  manifestVersion: 1;
  reportSchemaVersion: number;
  format: ReportFormat;
  sha256: string;
  bytes: number;
  sourceCount: number;
  claimCount: number;
  annotationCount: number;
  questionIncluded: boolean;
}

function buildReportManifest(
  report: ResearchReport,
  body: string,
  format: ReportFormat,
  options: { includeQuestion: boolean; includeAnnotations: boolean },
): ReportManifest {
  return {
    manifestVersion: 1,
    reportSchemaVersion: REPORT_SCHEMA_VERSION,
    format,
    sha256: sha256Hex(body),
    bytes: Buffer.byteLength(body, "utf8"),
    sourceCount: report.sources.length,
    claimCount: report.claims.length,
    annotationCount: options.includeAnnotations ? report.annotations.length : 0,
    questionIncluded: options.includeQuestion && report.question !== undefined,
  };
}

async function writeManifestSidecar(
  write: (path: string, content: string) => Promise<void>,
  out: string,
  manifest: ReportManifest,
): Promise<void> {
  await write(`${out}.manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function parseReportManifest(raw: unknown): ReportManifest | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  if (value["manifestVersion"] !== 1) return undefined;
  if (value["reportSchemaVersion"] !== REPORT_SCHEMA_VERSION) return undefined;
  if (!isReportFormat(value["format"])) return undefined;
  const sha256 = value["sha256"];
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(sha256)) return undefined;
  const bytes = value["bytes"];
  const sourceCount = value["sourceCount"];
  const claimCount = value["claimCount"];
  const annotationCount = value["annotationCount"];
  if (!nonNegativeInteger(bytes)) return undefined;
  if (!nonNegativeInteger(sourceCount)) return undefined;
  if (!nonNegativeInteger(claimCount)) return undefined;
  if (!nonNegativeInteger(annotationCount)) return undefined;
  if (typeof value["questionIncluded"] !== "boolean") return undefined;
  return {
    manifestVersion: 1,
    reportSchemaVersion: REPORT_SCHEMA_VERSION,
    format: value["format"],
    sha256,
    bytes,
    sourceCount,
    claimCount,
    annotationCount,
    questionIncluded: value["questionIncluded"],
  };
}

function reportFormat(flags: Map<string, string>): ReportFormat {
  const format = flags.get("format") ?? "markdown";
  if (!isReportFormat(format)) {
    throw new CliUsageError(`--format must be one of: ${REPORT_FORMATS.join(", ")}`);
  }
  return format;
}

function parseFlags(args: string[]): { positional: string[]; flags: Map<string, string> } {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const token = args[i] ?? "";
    if (token.startsWith("--")) {
      const flagName = token.slice(2);
      if (BOOLEAN_FLAGS.has(flagName)) {
        flags.set(flagName, "true");
      } else {
        const value = args[i + 1];
        if (value === undefined || value.startsWith("--")) {
          throw new CliUsageError(`missing value for ${token}`);
        }
        flags.set(flagName, value);
        i++;
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

class CliUsageError extends Error {}

function requireOwner(flags: Map<string, string>): string {
  const owner = flags.get("owner");
  if (owner === undefined || owner === "") throw new CliUsageError("--owner is required");
  return owner;
}

/**
 * Tenant scope for every data command (plan 035). Defaults to `default` so
 * single-owner usage is unchanged, but the predicate is always present: a
 * defaulted command cannot see a non-default tenant's rows.
 */
function tenantScope(flags: Map<string, string>): string {
  const tenant = flags.get("tenant") ?? DEFAULT_TENANT_ID;
  if (tenant.trim() === "") throw new CliUsageError("--tenant must be a non-empty tenant id");
  return tenant;
}

function parseLimit(flags: Map<string, string>): number {
  const raw = flags.get("limit") ?? "50";
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw new CliUsageError("--limit must be an integer from 1 to 500");
  }
  return limit;
}

function parseTimestamp(flagName: string, value: string) {
  try {
    return parseIsoTimestamp(value, flagName === "until" ? "end" : "start");
  } catch {
    throw new CliUsageError(
      `--${flagName} must be YYYY-MM-DD or a valid timezone-qualified ISO timestamp (Z or ±HH:MM; up to milliseconds)`,
    );
  }
}

/** Local file path for a file: database URL; undefined for memory or remote URLs. */
function localDatabasePath(dbUrl: string | undefined): string | undefined {
  if (dbUrl === undefined) return undefined;
  const trimmed = dbUrl.trim();
  if (!trimmed.toLowerCase().startsWith("file:")) return undefined;
  let raw = trimmed.slice("file:".length);
  if (raw.startsWith("//")) raw = raw.slice(2);
  const query = raw.indexOf("?");
  if (query !== -1) raw = raw.slice(0, query);
  if (raw === "" || raw === ":memory:") return undefined;
  return resolve(raw);
}

/** Default pre-maintenance snapshot path beside a local database file. */
function defaultRetentionBackupPath(dbUrl: string | undefined, now: Date): string | undefined {
  const dbPath = localDatabasePath(dbUrl);
  if (dbPath === undefined) return undefined;
  const stamp = now.toISOString().replace(/[-:.]/gu, "");
  return join(dirname(dbPath), `${basename(dbPath)}.pre-retention-${stamp}.db`);
}

/** `--format` for the research commands; validated before any SQL runs. */
function parseResearchFormat(flags: Map<string, string>): "table" | "json" {
  const format = flags.get("format") ?? "table";
  if (format !== "table" && format !== "json") {
    throw new CliUsageError("--format must be table or json");
  }
  return format;
}

/**
 * Displayed status: a completed run that stored no documents is degraded.
 * `failed` stays `failed` (it is only matched by the degraded *filter*).
 */
function effectiveResearchStatus(status: string, documentsStored: number): string {
  return status === "completed" && documentsStored === 0 ? "degraded" : status;
}

function parseStatus(rawStatus: string | undefined): string | undefined {
  if (rawStatus === undefined) return undefined;
  const valid = ["completed", "failed", "pending", "degraded"];
  if (!valid.includes(rawStatus)) {
    throw new CliUsageError(`--status must be one of: ${valid.join(", ")}`);
  }
  return rawStatus;
}

/** One output line per row (header first), so callers can line-split safely. */
function emitTable(
  out: (line: string) => void,
  rows: Array<Record<string, unknown>>,
  columns: string[],
): void {
  out(columns.join("\t"));
  for (const row of rows) out(columns.map((c) => String(row[c] ?? "")).join("\t"));
}

/**
 * Resolve one stored search run for `research diff`. Both sides are read under
 * the same owner+tenant, and a non-search or unknown id is indistinguishable
 * from a foreign one here (issue #271).
 */
async function loadResearchDiffRun(
  deps: CliDeps,
  scope: { owner: string; tenant: string },
  requestId: string,
): Promise<ResearchDiffRunInput | undefined> {
  const { owner, tenant } = scope;
  const reqRes = await deps.client.execute({
    sql: "SELECT id, owner_id, mode, question, status, created_at, completed_at FROM requests WHERE owner_id = ? AND tenant_id = ? AND id = ? AND mode = 'search'",
    args: [owner, tenant, requestId],
  });
  const reqRow = reqRes.rows[0];
  if (!reqRow) {
    deps.err(
      `error: research request ${requestId} not found for owner ${owner} in tenant ${tenant}`,
    );
    return undefined;
  }
  const docsRes = await deps.client.execute({
    sql: "SELECT id, canonical_url, content_hash FROM documents WHERE owner_id = ? AND tenant_id = ? AND request_id = ?",
    args: [owner, tenant, requestId],
  });
  return {
    request: {
      id: String(reqRow.id),
      status: String(reqRow.status),
      createdAt: String(reqRow.created_at),
      completedAt:
        reqRow.completed_at !== null && reqRow.completed_at !== undefined
          ? String(reqRow.completed_at)
          : null,
    },
    documents: docsRes.rows.map((d) => ({
      id: String(d.id),
      canonicalUrl: String(d.canonical_url),
      contentHash:
        d.content_hash === null || d.content_hash === undefined ? null : String(d.content_hash),
    })),
  };
}

/** `documentId:contentHash` pairs for one diff entry; `-` when a hash is missing. */
function formatResearchDiffHashes(refs: ReadonlyArray<ResearchDiffDocRef>): string {
  return refs.map((r) => `${r.documentId}:${r.contentHash ?? "-"}`).join(",");
}

export async function runCli(argv: string[], deps: CliDeps): Promise<number> {
  try {
    const [group, action, ...rest] = argv;
    const { flags } = parseFlags(rest);
    if (group === "backup" && action === "create") {
      const out = flags.get("out");
      if (out === undefined || out === "") throw new CliUsageError("--out is required");
      await backupToFile(deps.client, out, deps.dbUrl);
      deps.out(`backup_path\t${out}`);
      deps.out("status\tsuccess");
      return 0;
    }
    if (group === "owners" && action === "list") {
      const tenant = tenantScope(flags);
      const result = await deps.client.execute({
        sql: "SELECT id, display_name, created_at FROM owners WHERE tenant_id = ? ORDER BY id",
        args: [tenant],
      });
      emitTable(deps.out, result.rows as unknown as Array<Record<string, unknown>>, [
        "id",
        "display_name",
        "created_at",
      ]);
      return 0;
    }
    if (group === "usage" && action === "show") {
      const owner = requireOwner(flags);
      const tenant = tenantScope(flags);
      const day = flags.get("day");
      if (day === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
        throw new CliUsageError("--day must be YYYY-MM-DD");
      }
      // The shape check above admits impossible calendar days (2026-02-29);
      // the shared parser rejects those before the query runs.
      try {
        parseIsoTimestamp(day);
      } catch {
        throw new CliUsageError("--day must be YYYY-MM-DD");
      }
      const result = await deps.client.execute({
        sql: `SELECT kind, state, COUNT(*) AS entries,
                     COALESCE(SUM(input_tokens), 0) AS input_tokens,
                     COALESCE(SUM(output_tokens), 0) AS output_tokens,
                     COALESCE(SUM(search_calls), 0) AS search_calls,
                     COALESCE(SUM(fetches), 0) AS fetches
              FROM usage_ledger WHERE owner_id = ? AND day = ? AND tenant_id = ?
              GROUP BY kind, state ORDER BY kind, state`,
        args: [owner, day, tenant],
      });
      emitTable(deps.out, result.rows as unknown as Array<Record<string, unknown>>, [
        "kind",
        "state",
        "entries",
        "input_tokens",
        "output_tokens",
        "search_calls",
        "fetches",
      ]);
      return 0;
    }
    if (group === "evidence" && action === "list") {
      const owner = requireOwner(flags);
      const tenant = tenantScope(flags);
      const limit = parseLimit(flags);
      const result = await deps.client.execute({
        sql: `SELECT id, canonical_url, fetched_at, title FROM documents
              WHERE owner_id = ? AND tenant_id = ? ORDER BY fetched_at DESC LIMIT ?`,
        args: [owner, tenant, limit],
      });
      emitTable(deps.out, result.rows as unknown as Array<Record<string, unknown>>, [
        "id",
        "canonical_url",
        "fetched_at",
        "title",
      ]);
      return 0;
    }
    if (group === "evidence" && action === "export") {
      const owner = requireOwner(flags);
      const tenant = tenantScope(flags);
      const out = flags.get("out");
      if (out === undefined || out === "") throw new CliUsageError("--out is required");
      const documents = await deps.client.execute({
        sql: `SELECT id, canonical_url, original_url, content_hash, fetched_at, published_at, title
              FROM documents WHERE owner_id = ? AND tenant_id = ? ORDER BY fetched_at, id`,
        args: [owner, tenant],
      });
      const passages = await deps.client.execute({
        sql: `SELECT id, document_id, heading, excerpt, extraction_status
              FROM passages WHERE owner_id = ? AND tenant_id = ? ORDER BY document_id, id`,
        args: [owner, tenant],
      });
      const payload = {
        owner,
        tenant,
        exportedAt: new Date().toISOString(),
        documents: documents.rows,
        passages: passages.rows,
      };
      const write = deps.writeNewFile ?? ((p, c) => writeFile(p, c, { flag: "wx" }));
      await write(out, `${JSON.stringify(payload, null, 2)}\n`);
      deps.out(
        `exported ${documents.rows.length} documents and ${passages.rows.length} passages to ${out}`,
      );
      return 0;
    }
    if (group === "research" && action === "list") {
      const owner = requireOwner(flags);
      const tenant = tenantScope(flags);
      const limit = parseLimit(flags);
      const rawSince = flags.get("since");
      const rawUntil = flags.get("until");
      const since = rawSince !== undefined ? parseTimestamp("since", rawSince) : undefined;
      const until = rawUntil !== undefined ? parseTimestamp("until", rawUntil) : undefined;
      if (since !== undefined && until !== undefined && since.epochMs > until.epochMs) {
        throw new CliUsageError("--since must be at or before --until");
      }
      const statusFilter = parseStatus(flags.get("status"));
      const showQuestion = flags.get("show-question") === "true";
      const format = parseResearchFormat(flags);

      const conditions: string[] = ["r.owner_id = ?", "r.tenant_id = ?", "r.mode = 'search'"];
      const sqlArgs: Array<string | number> = [owner, tenant];

      if (since !== undefined) {
        conditions.push("r.created_at >= ?");
        sqlArgs.push(since.iso);
        if (since.epochMs % 1000 !== 0) {
          conditions.push("r.created_at <> ?");
          sqlArgs.push(since.wholeSecondIso);
        }
      }
      if (until !== undefined) {
        conditions.push("(r.created_at <= ? OR r.created_at = ?)");
        sqlArgs.push(until.iso, until.wholeSecondIso);
      }
      if (statusFilter !== undefined) {
        if (statusFilter === "completed") {
          conditions.push("r.status = 'completed'");
        } else if (statusFilter === "failed") {
          conditions.push("r.status = 'failed'");
        } else if (statusFilter === "pending") {
          conditions.push("r.status = 'pending'");
        } else if (statusFilter === "degraded") {
          conditions.push(
            "(r.status = 'failed' OR (r.status = 'completed' AND (SELECT COUNT(*) FROM documents d WHERE d.owner_id = r.owner_id AND d.tenant_id = r.tenant_id AND d.request_id = r.id) = 0))",
          );
        }
      }

      sqlArgs.push(limit);

      const sql = `
        SELECT
          r.id,
          r.status,
          r.created_at,
          r.completed_at,
          ${showQuestion ? "r.question" : "NULL AS question"},
          (SELECT COUNT(*) FROM documents d WHERE d.owner_id = r.owner_id AND d.tenant_id = r.tenant_id AND d.request_id = r.id) AS documents_stored,
          (SELECT COUNT(*) FROM passages p WHERE p.owner_id = r.owner_id AND p.tenant_id = r.tenant_id AND p.document_id IN (SELECT id FROM documents d WHERE d.owner_id = r.owner_id AND d.tenant_id = r.tenant_id AND d.request_id = r.id)) AS passages_stored,
          (SELECT COALESCE(SUM(u.fetches), 0) FROM usage_ledger u WHERE u.owner_id = r.owner_id AND u.tenant_id = r.tenant_id AND u.request_id = r.id AND u.kind = 'settlement') AS fetches,
          (SELECT COALESCE(SUM(u.search_calls), 0) FROM usage_ledger u WHERE u.owner_id = r.owner_id AND u.tenant_id = r.tenant_id AND u.request_id = r.id AND u.kind = 'settlement') AS search_calls
        FROM requests r
        WHERE ${conditions.join(" AND ")}
        ORDER BY
          CASE
            WHEN length(r.created_at) = 20 THEN substr(r.created_at, 1, 19) || '.000Z'
            ELSE r.created_at
          END DESC,
          r.id DESC
        LIMIT ?
      `;

      const result = await deps.client.execute({ sql, args: sqlArgs });

      // One allowlisted row per result, in the table's column order: no raw
      // row, question (unless opted in), page text or excerpt is ever emitted.
      const formattedRows = result.rows.map((row) => {
        const documentsStored = Number(row.documents_stored ?? 0);
        return {
          id: String(row.id),
          status: effectiveResearchStatus(String(row.status), documentsStored),
          created_at: String(row.created_at),
          completed_at: row.completed_at ? String(row.completed_at) : null,
          documents_stored: documentsStored,
          passages_stored: Number(row.passages_stored ?? 0),
          fetches: Number(row.fetches ?? 0),
          search_calls: Number(row.search_calls ?? 0),
          question: showQuestion && row.question ? String(row.question) : "[REDACTED]",
        };
      });

      if (format === "json") {
        deps.out(JSON.stringify({ schemaVersion: 1, runs: formattedRows }));
        return 0;
      }

      emitTable(deps.out, formattedRows as unknown as Array<Record<string, unknown>>, [
        "id",
        "status",
        "created_at",
        "completed_at",
        "documents_stored",
        "passages_stored",
        "fetches",
        "search_calls",
        "question",
      ]);
      return 0;
    }
    if (group === "research" && action === "show") {
      const owner = requireOwner(flags);
      const tenant = tenantScope(flags);
      const requestId = flags.get("request");
      if (requestId === undefined || requestId === "") {
        throw new CliUsageError("--request is required");
      }
      const showQuestion = flags.get("show-question") === "true";
      const out = flags.get("out");

      const reqRes = await deps.client.execute({
        sql: "SELECT id, owner_id, mode, question, status, created_at, completed_at FROM requests WHERE owner_id = ? AND tenant_id = ? AND id = ? AND mode = 'search'",
        args: [owner, tenant, requestId],
      });

      const reqRow = reqRes.rows[0];
      if (!reqRow) {
        deps.err(
          `error: research request ${requestId} not found for owner ${owner} in tenant ${tenant}`,
        );
        return 1;
      }

      const docsRes = await deps.client.execute({
        sql: "SELECT id, canonical_url, original_url, content_hash, title, fetched_at, relevance_score FROM documents WHERE owner_id = ? AND tenant_id = ? AND request_id = ? ORDER BY fetched_at, id",
        args: [owner, tenant, requestId],
      });

      const passagesRes = await deps.client.execute({
        sql: "SELECT p.id, p.document_id, p.heading, p.extraction_status, p.noise_class, p.created_at FROM passages p JOIN documents d ON p.document_id = d.id AND p.owner_id = d.owner_id AND p.tenant_id = d.tenant_id WHERE p.owner_id = ? AND p.tenant_id = ? AND d.request_id = ? ORDER BY p.document_id, p.id",
        args: [owner, tenant, requestId],
      });

      const embeddedRes = await deps.client.execute({
        sql: "SELECT COUNT(DISTINCT pe.passage_id) AS embedded_count FROM passage_embeddings pe JOIN passages p ON pe.passage_id = p.id AND pe.owner_id = p.owner_id AND pe.tenant_id = p.tenant_id JOIN documents d ON p.document_id = d.id AND p.owner_id = d.owner_id AND p.tenant_id = d.tenant_id WHERE pe.owner_id = ? AND pe.tenant_id = ? AND d.request_id = ?",
        args: [owner, tenant, requestId],
      });

      const usageRes = await deps.client.execute({
        sql: "SELECT kind, state, COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens, COALESCE(SUM(search_calls), 0) AS search_calls, COALESCE(SUM(fetches), 0) AS fetches FROM usage_ledger WHERE owner_id = ? AND tenant_id = ? AND request_id = ? GROUP BY kind, state",
        args: [owner, tenant, requestId],
      });

      let totalSearchCalls = 0;
      let totalFetches = 0;
      for (const u of usageRes.rows) {
        if (String(u.kind) === "settlement") {
          totalSearchCalls += Number(u.search_calls ?? 0);
          totalFetches += Number(u.fetches ?? 0);
        }
      }

      const createdAtStr = String(reqRow.created_at);
      const completedAtStr = reqRow.completed_at ? String(reqRow.completed_at) : undefined;
      let durationMs: number | undefined;
      if (completedAtStr) {
        durationMs = new Date(completedAtStr).getTime() - new Date(createdAtStr).getTime();
      }

      const rawStatus = String(reqRow.status);
      const docsCount = docsRes.rows.length;
      const effectiveStatus = effectiveResearchStatus(rawStatus, docsCount);

      const embeddedCount = Number(embeddedRes.rows[0]?.embedded_count ?? 0);

      const receipt = {
        request: {
          id: String(reqRow.id),
          ownerId: String(reqRow.owner_id),
          tenant,
          mode: String(reqRow.mode),
          status: effectiveStatus,
          rawStatus: rawStatus,
          question: showQuestion ? String(reqRow.question) : "[REDACTED]",
          createdAt: createdAtStr,
          completedAt: completedAtStr ?? null,
          durationMs: durationMs ?? null,
        },
        counters: {
          documentsStored: docsCount,
          passagesStored: passagesRes.rows.length,
          embeddedPassages: embeddedCount,
          searchCalls: totalSearchCalls,
          fetches: totalFetches,
        },
        documents: docsRes.rows.map((d) => {
          const score =
            d.relevance_score !== null && d.relevance_score !== undefined
              ? Number(d.relevance_score)
              : null;
          return {
            id: String(d.id),
            canonical_url: String(d.canonical_url),
            content_hash: String(d.content_hash),
            original_url: String(d.original_url),
            title: d.title ? String(d.title) : null,
            fetched_at: String(d.fetched_at),
            relevance_score: score,
            canonicalUrl: String(d.canonical_url),
            contentHash: String(d.content_hash),
            originalUrl: String(d.original_url),
            fetchedAt: String(d.fetched_at),
            relevanceScore: score,
          };
        }),
        usage: usageRes.rows,
      };

      if (out !== undefined && out !== "") {
        const write = deps.writeNewFile ?? ((p, c) => writeFile(p, c, { flag: "wx" }));
        await write(out, `${JSON.stringify(receipt, null, 2)}\n`);
        deps.out(`exported research run receipt for ${requestId} to ${out}`);
        return 0;
      }

      deps.out(`request_id\t${receipt.request.id}`);
      deps.out(`owner_id\t${receipt.request.ownerId}`);
      deps.out(`tenant_id\t${receipt.request.tenant}`);
      deps.out(`status\t${receipt.request.status}`);
      deps.out(`created_at\t${receipt.request.createdAt}`);
      deps.out(`completed_at\t${receipt.request.completedAt ?? ""}`);
      deps.out(`duration_ms\t${receipt.request.durationMs ?? ""}`);
      deps.out(`question\t${receipt.request.question}`);
      deps.out(`documents_stored\t${receipt.counters.documentsStored}`);
      deps.out(`passages_stored\t${receipt.counters.passagesStored}`);
      deps.out(`embedded_passages\t${receipt.counters.embeddedPassages}`);
      deps.out(`search_calls\t${receipt.counters.searchCalls}`);
      deps.out(`fetches\t${receipt.counters.fetches}`);

      if (receipt.documents.length > 0) {
        deps.out("");
        deps.out("documents:");
        emitTable(deps.out, receipt.documents as unknown as Array<Record<string, unknown>>, [
          "id",
          "canonical_url",
          "content_hash",
          "title",
          "fetched_at",
          "relevance_score",
        ]);
      }

      return 0;
    }
    if (group === "research" && action === "diff") {
      const owner = requireOwner(flags);
      const tenant = tenantScope(flags);
      const fromId = flags.get("from");
      const toId = flags.get("to");
      if (fromId === undefined || fromId === "") throw new CliUsageError("--from is required");
      if (toId === undefined || toId === "") throw new CliUsageError("--to is required");
      const format = parseResearchFormat(flags);
      const out = flags.get("out");

      const scope = { owner, tenant };
      const from = await loadResearchDiffRun(deps, scope, fromId);
      if (from === undefined) return 1;
      const to = await loadResearchDiffRun(deps, scope, toId);
      if (to === undefined) return 1;

      const { diffResearchRuns } = await import("@do-sift/server");
      const diff = diffResearchRuns(from, to);

      if (format === "json") {
        // deterministic output: key order is fixed by construction and every
        // group is URL-sorted (schema version 1)
        const body = `${JSON.stringify(diff, null, 2)}\n`;
        if (out !== undefined && out !== "") {
          const write = deps.writeNewFile ?? ((p, c) => writeFile(p, c, { flag: "wx" }));
          await write(out, body);
          deps.out(`exported research diff for ${fromId} -> ${toId} to ${out}`);
          return 0;
        }
        for (const line of body.trimEnd().split("\n")) deps.out(line);
        return 0;
      }

      deps.out(`research diff schema=${diff.schemaVersion}`);
      deps.out(`from\t${diff.from.requestId}\t${diff.from.status}\tcomplete=${diff.from.complete}`);
      deps.out(`to\t${diff.to.requestId}\t${diff.to.status}\tcomplete=${diff.to.complete}`);
      for (const summary of [diff.from, diff.to]) {
        if (!summary.complete) {
          deps.out(
            `warning: run ${summary.requestId} is not complete (${summary.status}); empty groups cannot imply a source was deleted`,
          );
        }
      }
      const groups = [
        ["added", diff.added],
        ["absent-from-second-run", diff.absentFromSecondRun],
        ["changed", diff.changed],
        ["unchanged", diff.unchanged],
        ["unknown", diff.unknown],
      ] as const;
      for (const [name, entries] of groups) {
        deps.out(`${name}\t${entries.length}`);
        for (const e of entries) {
          deps.out(
            `${name}\t${e.url}\t${formatResearchDiffHashes(e.from)}\t${formatResearchDiffHashes(e.to)}`,
          );
        }
      }
      return 0;
    }
    if (group === "analytics" && action === "summarize") {
      const input = flags.get("in");
      if (input === undefined || input === "") throw new CliUsageError("--in is required");
      const format = flags.get("format") ?? "table";
      if (format !== "table" && format !== "json") {
        throw new CliUsageError("--format must be table or json");
      }
      let raw: unknown;
      try {
        raw = JSON.parse(readFileSync(input, "utf8")) as unknown;
      } catch (error) {
        throw new Error(`could not read ${input}: ${String(error)}`);
      }
      if (!Array.isArray(raw)) throw new Error(`${input} must contain a JSON array of eval rows`);
      const rows = raw.map((item, index) => {
        if (typeof item !== "object" || item === null || Array.isArray(item)) {
          throw new Error(`${input} row ${index} must be an object`);
        }
        const value = item as Record<string, unknown>;
        const id = value["id"];
        const provider = value["provider"];
        const dataset = value["dataset"];
        const recall = value["recall"];
        const latencyMs = value["latencyMs"];
        const createdDay = value["createdDay"];
        if (
          typeof id !== "string" ||
          typeof provider !== "string" ||
          typeof dataset !== "string" ||
          typeof recall !== "number" ||
          typeof latencyMs !== "number" ||
          typeof createdDay !== "string"
        ) {
          throw new Error(
            `${input} row ${index} must have id/provider/dataset strings, recall/latencyMs numbers, and a createdDay string`,
          );
        }
        return { id, provider, dataset, recall, latencyMs, createdDay };
      });
      // Loaded lazily: the native DuckDB binding is needed only by this
      // offline command, never by `owners list` or the retention commands.
      const { aggregateEvalResults } = await import("@do-sift/analytics");
      const aggregates = await aggregateEvalResults(rows);
      const body =
        format === "json"
          ? `${JSON.stringify(aggregates, null, 2)}\n`
          : [
              "provider\tdataset\tn\tmean_recall\tmin_recall\tmax_recall\tmean_latency",
              ...aggregates.map((a) =>
                [
                  a.provider,
                  a.dataset,
                  a.n,
                  a.meanRecall,
                  a.minRecall,
                  a.maxRecall,
                  a.meanLatency,
                ].join("\t"),
              ),
              "",
            ].join("\n");
      const out = flags.get("out");
      if (out !== undefined && out !== "") {
        const write = deps.writeNewFile ?? ((p, c) => writeFile(p, c, { flag: "wx" }));
        await write(out, body);
        deps.out(`exported ${aggregates.length} aggregate group(s) to ${out}`);
        return 0;
      }
      for (const line of body.trimEnd().split("\n")) deps.out(line);
      return 0;
    }
    if (group === "report" && action === "verify") {
      const input = flags.get("in");
      if (input === undefined || input === "") {
        throw new CliUsageError("--in is required");
      }
      const sidecarPath = flags.get("sidecar") ?? `${input}.sha256`;
      let content: string;
      let sidecar: string;
      try {
        content = readFileSync(input, "utf8");
      } catch {
        deps.err(`error: cannot read report ${input}`);
        return 1;
      }
      try {
        sidecar = readFileSync(sidecarPath, "utf8");
      } catch {
        deps.err(`error: cannot read checksum ${sidecarPath}`);
        return 1;
      }
      const match = /^([0-9a-f]{64}) [ *](.+?)\r?\n?$/u.exec(sidecar);
      if (match === null) {
        deps.err("error: checksum file must be '<sha256>  <filename>'");
        return 1;
      }
      const expected = match[1] ?? "";
      const named = match[2] ?? "";
      if (named !== basename(input)) {
        deps.err(`error: checksum names ${named}, expected ${basename(input)}`);
        return 1;
      }
      const actual = sha256Hex(content);
      if (actual !== expected) {
        deps.err(`error: checksum mismatch for ${input}`);
        return 1;
      }
      let manifestPath: string | undefined;
      const manifestFile = flags.get("manifest-file");
      if (flags.get("manifest") === "true" || (manifestFile !== undefined && manifestFile !== "")) {
        manifestPath =
          manifestFile === undefined || manifestFile === ""
            ? `${input}.manifest.json`
            : manifestFile;
        let rawManifest: string;
        try {
          rawManifest = readFileSync(manifestPath, "utf8");
        } catch {
          deps.err(`error: cannot read manifest ${manifestPath}`);
          return 1;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawManifest) as unknown;
        } catch {
          deps.err(`error: manifest is not valid JSON`);
          return 1;
        }
        const manifest = parseReportManifest(parsed);
        if (manifest === undefined) {
          deps.err("error: manifest does not match the report manifest schema");
          return 1;
        }
        if (manifest.sha256 !== actual) {
          deps.err(`error: manifest checksum mismatch for ${input}`);
          return 1;
        }
        if (manifest.bytes !== Buffer.byteLength(content, "utf8")) {
          deps.err(`error: manifest byte count mismatch for ${input}`);
          return 1;
        }
      }
      deps.out(
        `verified ${input} sha256 ${actual}` +
          (manifestPath === undefined ? "" : ` manifest ${manifestPath}`),
      );
      return 0;
    }
    if (group === "report" && action === "answer") {
      const owner = requireOwner(flags);
      const tenant = tenantScope(flags);
      const answerId = flags.get("answer");
      if (answerId === undefined || answerId === "") {
        throw new CliUsageError("--answer is required");
      }
      const format = reportFormat(flags);
      const repos = new Repositories(deps.client, tenant);
      const input = await repos.answers.reportInput(owner, answerId);
      if (input === undefined) {
        deps.err(`error: answer ${answerId} not found for owner ${owner} in tenant ${tenant}`);
        return 1;
      }
      const report = buildAnswerReport({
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
      // The stored question stays private unless explicitly opted in, matching
      // `POST /api/reports/export`.
      const rendered = renderReport(report, format, {
        includeQuestion: flags.get("include-question") === "true",
        includeAnnotations: false,
      });
      const out = flags.get("out");
      const writeChecksum = flags.get("checksum") === "true";
      const writeManifest = flags.get("manifest") === "true";
      if (writeChecksum && (out === undefined || out === "")) {
        throw new CliUsageError("--checksum requires --out");
      }
      if (writeManifest && (out === undefined || out === "")) {
        throw new CliUsageError("--manifest requires --out");
      }
      if (out !== undefined && out !== "") {
        const write = deps.writeNewFile ?? ((p, c) => writeFile(p, c, { flag: "wx" }));
        await write(out, rendered.body);
        if (writeChecksum) await writeChecksumSidecar(write, out, rendered.body);
        if (writeManifest) {
          await writeManifestSidecar(
            write,
            out,
            buildReportManifest(report, rendered.body, format, {
              includeQuestion: flags.get("include-question") === "true",
              includeAnnotations: false,
            }),
          );
        }
        deps.out(
          `exported ${format} report for ${answerId} to ${out}; sha256 ${sha256Hex(rendered.body)}`,
        );
        return 0;
      }
      deps.out(rendered.body.trimEnd());
      return 0;
    }
    if (group === "report" && action === "collection") {
      const owner = requireOwner(flags);
      const tenant = tenantScope(flags);
      const collectionId = flags.get("collection");
      if (collectionId === undefined || collectionId === "") {
        throw new CliUsageError("--collection is required");
      }
      const format = reportFormat(flags);
      const repo = new CollectionsRepository(deps.client, owner, tenant);
      const collection = await repo.get(collectionId);
      if (collection === undefined) {
        deps.err(
          `error: collection ${collectionId} not found for owner ${owner} in tenant ${tenant}`,
        );
        return 1;
      }
      const [items, notes] = await Promise.all([
        repo.itemsUpTo(collectionId, MAX_COLLECTION_REPORT_ATTACHMENTS + 1),
        repo.notes(collectionId),
      ]);
      assertCollectionReportSize(items.length);
      const report = buildCollectionReport({
        title: collection.title,
        description: collection.description,
        createdAt: collection.createdAt,
        // Legacy references without a metadata snapshot stay omitted; the
        // report never invents a URL or retrieval time.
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
      // Owner notes stay private unless explicitly opted in, matching
      // `POST /api/reports/export`.
      const rendered = renderReport(report, format, {
        includeQuestion: false,
        includeAnnotations: flags.get("include-annotations") === "true",
      });
      const out = flags.get("out");
      const writeChecksum = flags.get("checksum") === "true";
      const writeManifest = flags.get("manifest") === "true";
      if (writeChecksum && (out === undefined || out === "")) {
        throw new CliUsageError("--checksum requires --out");
      }
      if (writeManifest && (out === undefined || out === "")) {
        throw new CliUsageError("--manifest requires --out");
      }
      if (out !== undefined && out !== "") {
        const write = deps.writeNewFile ?? ((p, c) => writeFile(p, c, { flag: "wx" }));
        await write(out, rendered.body);
        if (writeChecksum) await writeChecksumSidecar(write, out, rendered.body);
        if (writeManifest) {
          await writeManifestSidecar(
            write,
            out,
            buildReportManifest(report, rendered.body, format, {
              includeQuestion: false,
              includeAnnotations: flags.get("include-annotations") === "true",
            }),
          );
        }
        deps.out(
          `exported ${format} report for collection ${collectionId} to ${out}; sha256 ${sha256Hex(rendered.body)}`,
        );
        return 0;
      }
      deps.out(rendered.body.trimEnd());
      return 0;
    }
    if (group === "collections" && action === "backfill") {
      const owner = requireOwner(flags);
      const tenant = tenantScope(flags);
      const collectionId = flags.get("collection");
      const repo = new CollectionsRepository(deps.client, owner, tenant);
      if (collectionId !== undefined && collectionId !== "") {
        const collection = await repo.get(collectionId);
        if (collection === undefined) {
          deps.err(
            `error: collection ${collectionId} not found for owner ${owner} in tenant ${tenant}`,
          );
          return 1;
        }
      }
      const receipt = await repo.backfillEvidenceMetadata({
        ...(collectionId === undefined || collectionId === "" ? {} : { collectionId }),
        dryRun: flags.get("dry-run") === "true",
      });
      deps.out(`owner_id\t${owner}`);
      deps.out(`tenant_id\t${tenant}`);
      deps.out(
        `collection_id\t${collectionId === undefined || collectionId === "" ? "*" : collectionId}`,
      );
      deps.out(`mode\t${receipt.dryRun ? "dry-run" : "backfill"}`);
      deps.out(`scanned\t${receipt.scanned}`);
      deps.out(`updated\t${receipt.updated}`);
      deps.out(`unresolved\t${receipt.unresolved}`);
      return 0;
    }
    if (group === "retention" && action === "prune") {
      const owner = requireOwner(flags);
      const tenant = tenantScope(flags);
      const rawRetentionDays = flags.get("retention-days");
      const rawCutoff = flags.get("cutoff");

      if (rawRetentionDays === undefined && rawCutoff === undefined) {
        throw new CliUsageError("either --retention-days or --cutoff is required");
      }
      if (rawRetentionDays !== undefined && rawCutoff !== undefined) {
        throw new CliUsageError("cannot specify both --retention-days and --cutoff");
      }

      let retentionDays: number | undefined;
      let beforeIso: string | undefined;

      if (rawRetentionDays !== undefined) {
        retentionDays = Number(rawRetentionDays);
        if (!Number.isInteger(retentionDays) || retentionDays < 1) {
          throw new CliUsageError("--retention-days must be a positive integer");
        }
      }

      if (rawCutoff !== undefined) {
        beforeIso = parseTimestamp("cutoff", rawCutoff).iso;
      }

      const explicitDryRun = flags.get("dry-run") === "true";
      const confirmed = flags.get("confirm") === "true";

      // If dry-run is explicitly requested or confirm is not provided, run in dry-run mode
      const dryRun = explicitDryRun || !confirmed;
      const now = deps.now ?? new Date();
      const rawBackup = flags.get("backup");
      if (rawBackup !== undefined && rawBackup.trim() === "") {
        throw new CliUsageError("--backup requires a file path");
      }
      if (beforeIso !== undefined) {
        beforeIso = validateCutoffIso(beforeIso, now);
      }
      if (dryRun && rawBackup !== undefined) {
        throw new CliUsageError(
          "--backup is only valid for a confirmed prune (--dry-run takes no snapshot)",
        );
      }
      let backupPath: string | undefined;
      if (!dryRun) {
        backupPath = rawBackup ?? defaultRetentionBackupPath(deps.dbUrl, now);
        if (backupPath === undefined) {
          throw new CliUsageError(
            "--backup <new-file.db> is required for a confirmed prune when the database is not a local file",
          );
        }
        try {
          await backupToFile(deps.client, backupPath, deps.dbUrl);
        } catch (error) {
          throw new Error(
            `pre-maintenance backup failed; no retention rows were pruned: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      const receipt = await executeOwnerRetention(deps.client, {
        ownerId: owner,
        tenantId: tenant,
        retentionDays,
        beforeIso,
        dryRun,
        now,
        pruneArchivedCollections: flags.get("prune-collections") === "true",
      });

      if (!receipt.success) {
        deps.err(`error: retention failed: ${receipt.error}`);
        return 1;
      }

      const out = flags.get("out");
      if (out !== undefined && out !== "") {
        const write = deps.writeNewFile ?? ((p, c) => writeFile(p, c, { flag: "wx" }));
        const exported = backupPath === undefined ? receipt : { ...receipt, backupPath };
        await write(out, `${JSON.stringify(exported, null, 2)}\n`);
        deps.out(`exported retention receipt to ${out}`);
        return 0;
      }

      deps.out(`owner_id\t${receipt.ownerId}`);
      deps.out(`cutoff\t${receipt.cutoff}`);
      deps.out(`mode\t${receipt.dryRun ? "dry-run" : "prune"}`);
      if (backupPath !== undefined) deps.out(`backup_path\t${backupPath}`);
      deps.out(`candidate_terminal_jobs\t${receipt.candidates.terminalJobs}`);
      deps.out(`candidate_closed_usage\t${receipt.candidates.closedUsage}`);
      deps.out(`candidate_archived_collections\t${receipt.candidates.archivedCollections}`);
      deps.out(`deleted_terminal_jobs\t${receipt.deleted.terminalJobs}`);
      deps.out(`deleted_closed_usage\t${receipt.deleted.closedUsage}`);
      deps.out(`deleted_archived_collections\t${receipt.deleted.archivedCollections}`);
      deps.out(`duration_ms\t${receipt.durationMs}`);
      deps.out(`status\tsuccess`);

      if (receipt.dryRun && !confirmed) {
        deps.out("notice: dry-run mode completed. To execute deletion, pass --confirm");
      }

      return 0;
    }
    if (group === "retention" && action === "prune-changes") {
      const tenant = flags.get("tenant");
      if (tenant === undefined || tenant === "") throw new CliUsageError("--tenant is required");
      const rawRetentionDays = flags.get("retention-days");
      const rawCutoff = flags.get("cutoff");

      if (rawRetentionDays === undefined && rawCutoff === undefined) {
        throw new CliUsageError("either --retention-days or --cutoff is required");
      }
      if (rawRetentionDays !== undefined && rawCutoff !== undefined) {
        throw new CliUsageError("cannot specify both --retention-days and --cutoff");
      }

      let retentionDays: number | undefined;
      let beforeIso: string | undefined;

      if (rawRetentionDays !== undefined) {
        retentionDays = Number(rawRetentionDays);
        if (!Number.isInteger(retentionDays) || retentionDays < 1) {
          throw new CliUsageError("--retention-days must be a positive integer");
        }
        if (retentionDays < MIN_MEMBER_CHANGE_RETENTION_DAYS) {
          throw new CliUsageError(
            `--retention-days must be at least ${MIN_MEMBER_CHANGE_RETENTION_DAYS} to keep a reviewable membership history`,
          );
        }
      }

      if (rawCutoff !== undefined) {
        beforeIso = parseTimestamp("cutoff", rawCutoff).iso;
      }

      const explicitDryRun = flags.get("dry-run") === "true";
      const confirmed = flags.get("confirm") === "true";
      const dryRun = explicitDryRun || !confirmed;

      const receipt = await pruneMemberChangeLog(deps.client, {
        tenantId: tenant,
        retentionDays,
        beforeIso,
        dryRun,
        now: deps.now,
      });

      if (!receipt.success) {
        deps.err(`error: retention failed: ${receipt.error}`);
        return 1;
      }

      const out = flags.get("out");
      if (out !== undefined && out !== "") {
        const write = deps.writeNewFile ?? ((p, c) => writeFile(p, c, { flag: "wx" }));
        await write(out, `${JSON.stringify(receipt, null, 2)}\n`);
        deps.out(`exported retention receipt to ${out}`);
        return 0;
      }

      deps.out(`tenant_id\t${receipt.tenantId}`);
      deps.out(`cutoff\t${receipt.cutoff}`);
      deps.out(`mode\t${receipt.dryRun ? "dry-run" : "prune"}`);
      deps.out(`candidate_changes\t${receipt.candidates}`);
      deps.out(`deleted_changes\t${receipt.deleted}`);
      deps.out(`duration_ms\t${receipt.durationMs}`);
      deps.out(`status\tsuccess`);

      if (receipt.dryRun && !confirmed) {
        deps.out("notice: dry-run mode completed. To execute deletion, pass --confirm");
      }

      return 0;
    }
    deps.err(USAGE);
    return 2;
  } catch (error) {
    if (error instanceof CliUsageError) {
      deps.err(`error: ${error.message}\n\n${USAGE}`);
      return 2;
    }
    deps.err(`error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
