/**
 * Durable job queue (CORE-07) over the jobs table from migration 0002.
 *
 * Semantics: FIFO per owner; a lease marks a job 'leased' with a deadline —
 * a crashed worker's lease expires and the job is reclaimed by a later
 * leaseNext (attempts keep counting). fail() requeues until maxAttempts,
 * then dead-letters with the last error. Every operation is owner-scoped
 * and takes an explicit nowMs so tests are deterministic.
 *
 * The queue is storage, not execution: it never runs jobs, and it never
 * grants capabilities — runners (SRC/BRW) claim work and answer for it.
 */
import { randomUUID } from "node:crypto";
import type { Client, Row } from "@libsql/client";
import { DEFAULT_TENANT_ID } from "@do-sift/contracts";

export interface JobQueueOptions {
  /** Lease attempts before dead-lettering; default 3. */
  maxAttempts?: number | undefined;
  /** Lease duration in ms; default 60_000. */
  leaseMs?: number | undefined;
  /**
   * Tenant this queue is bound to (plan 024). Queues never claim, complete,
   * or inspect another tenant's jobs, even for the same owner id string.
   * Defaults to the migration-0011 backfill tenant.
   */
  tenantId?: string | undefined;
}

const DEFAULTS = { maxAttempts: 3, leaseMs: 60_000 };

export type JobStatus = "queued" | "leased" | "done" | "dead";

export interface JobRecord {
  id: string;
  ownerId: string;
  kind: string;
  payload: Record<string, unknown>;
  status: JobStatus;
  attempts: number;
  leaseUntil?: string | undefined;
  lastError?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export class JobQueueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobQueueError";
  }
}

function jobFromRow(row: Row): JobRecord {
  const leaseUntil =
    row.lease_until === null || row.lease_until === undefined ? undefined : String(row.lease_until);
  const lastError =
    row.last_error === null || row.last_error === undefined ? undefined : String(row.last_error);
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    kind: String(row.kind),
    payload: JSON.parse(String(row.payload_json)) as Record<string, unknown>,
    status: String(row.status) as JobStatus,
    attempts: Number(row.attempts),
    leaseUntil,
    lastError,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

const iso = (ms: number): string => new Date(ms).toISOString();
const LEASE_EXPIRY_REASON = "lease expired at max attempts";

export class JobQueue {
  private get maxAttempts(): number {
    return this.options.maxAttempts ?? DEFAULTS.maxAttempts;
  }

  private get leaseMs(): number {
    return this.options.leaseMs ?? DEFAULTS.leaseMs;
  }

  readonly tenantId: string;

  constructor(
    private readonly client: Client,
    private readonly options: JobQueueOptions = {},
  ) {
    // Assigned in the constructor body: field initializers run before a
    // parameter property exists on `this`.
    this.tenantId = options.tenantId ?? DEFAULT_TENANT_ID;
  }

  async enqueue(
    ownerId: string,
    kind: string,
    payload: Record<string, unknown>,
    nowMs: number,
  ): Promise<string> {
    const id = randomUUID();
    await this.client.execute({
      sql: "INSERT INTO jobs (id, tenant_id, owner_id, kind, payload_json, status, attempts, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'queued', 0, ?, ?)",
      args: [id, this.tenantId, ownerId, kind, JSON.stringify(payload), iso(nowMs), iso(nowMs)],
    });
    return id;
  }

  /**
   * Claim the oldest runnable job for this owner: 'queued', or 'leased'
   * whose lease has expired. Jobs at the attempt cap are dead-lettered before
   * selecting the next eligible job. Expiration is inclusive at lease_until.
   * The write transaction keeps expiry bookkeeping and claiming atomic.
   */
  async leaseNext(ownerId: string, nowMs: number): Promise<JobRecord | undefined> {
    const tx = await this.client.transaction("write");
    try {
      const now = iso(nowMs);
      await tx.execute({
        sql: `UPDATE jobs SET status = 'dead', lease_until = NULL, last_error = ?, updated_at = ?
              WHERE tenant_id = ? AND owner_id = ? AND status = 'leased'
                AND lease_until IS NOT NULL AND lease_until <= ? AND attempts >= ?`,
        args: [LEASE_EXPIRY_REASON, now, this.tenantId, ownerId, now, this.maxAttempts],
      });
      const candidate = await tx.execute({
        sql: `SELECT id FROM jobs
              WHERE tenant_id = ? AND owner_id = ? AND attempts < ?
                AND (status = 'queued'
                  OR (status = 'leased' AND lease_until IS NOT NULL AND lease_until <= ?))
              ORDER BY created_at
              LIMIT 1`,
        args: [this.tenantId, ownerId, this.maxAttempts, now],
      });
      const id = candidate.rows[0] ? String(candidate.rows[0].id) : undefined;
      if (id === undefined) {
        await tx.commit();
        return undefined;
      }
      const leaseUntil = iso(nowMs + this.leaseMs);
      const claimed = await tx.execute({
        sql: `UPDATE jobs SET status = 'leased', attempts = attempts + 1, lease_until = ?, updated_at = ?
              WHERE id = ? AND owner_id = ? AND tenant_id = ? AND attempts < ?
                AND (status = 'queued'
                  OR (status = 'leased' AND lease_until IS NOT NULL AND lease_until <= ?))`,
        args: [leaseUntil, now, id, ownerId, this.tenantId, this.maxAttempts, now],
      });
      if (claimed.rowsAffected === 0) {
        await tx.commit();
        return undefined;
      }
      const fresh = await tx.execute({
        sql: "SELECT * FROM jobs WHERE id = ? AND owner_id = ? AND tenant_id = ?",
        args: [id, ownerId, this.tenantId],
      });
      await tx.commit();
      const row = fresh.rows[0];
      return row ? jobFromRow(row) : undefined;
    } catch (e) {
      await tx.rollback().catch(() => {});
      throw e;
    }
  }

  /** Complete only the active, unexpired lease identified by its attempt. */
  async complete(ownerId: string, id: string, attempt: number, nowMs: number): Promise<void> {
    const now = iso(nowMs);
    const res = await this.client.execute({
      sql: `UPDATE jobs SET status = 'done', lease_until = NULL, updated_at = ?
            WHERE id = ? AND owner_id = ? AND tenant_id = ? AND status = 'leased'
              AND attempts = ? AND lease_until IS NOT NULL AND lease_until > ?`,
      args: [now, id, ownerId, this.tenantId, attempt, now],
    });
    if (res.rowsAffected === 0) {
      throw new JobQueueError(`job ${id} is not completable for owner ${ownerId}`);
    }
  }

  /**
   * Fail the active, unexpired lease identified by its attempt. Requeues while
   * attempts remain; the attempt at maxAttempts is dead-lettered.
   */
  async fail(
    ownerId: string,
    id: string,
    attempt: number,
    errorMessage: string,
    nowMs: number,
  ): Promise<"requeued" | "dead"> {
    const now = iso(nowMs);
    const dead = attempt >= this.maxAttempts;
    const res = await this.client.execute({
      sql: `UPDATE jobs SET status = ?, lease_until = NULL, last_error = ?, updated_at = ?
            WHERE id = ? AND owner_id = ? AND tenant_id = ? AND status = 'leased'
              AND attempts = ? AND lease_until IS NOT NULL AND lease_until > ?`,
      args: [dead ? "dead" : "queued", errorMessage, now, id, ownerId, this.tenantId, attempt, now],
    });
    if (res.rowsAffected === 0) {
      throw new JobQueueError(`job ${id} is not completable for owner ${ownerId}`);
    }
    return dead ? "dead" : "requeued";
  }

  async get(ownerId: string, id: string): Promise<JobRecord | undefined> {
    const res = await this.client.execute({
      sql: "SELECT * FROM jobs WHERE id = ? AND owner_id = ? AND tenant_id = ?",
      args: [id, ownerId, this.tenantId],
    });
    const row = res.rows[0];
    return row ? jobFromRow(row) : undefined;
  }
}
