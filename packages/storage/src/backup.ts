/**
 * Backup/restore rehearsal (OPS-01, plan 007, ADR 0002; no-replace
 * publication fix, plan 135, issue #330). Backup is a consistent SQLite
 * snapshot via `VACUUM INTO` — one statement, no locking games, valid as a
 * standalone database file — written to a private staging directory next to
 * the destination and published with an atomic no-replace hard link.
 * "Restore" is opening that snapshot; `verifyRestore` proves the copy matches
 * (per-table row counts plus the owners registry's full content).
 *
 * Local engines only: `VACUUM INTO <path>` writes server-side, which is
 * exactly right for `file:`/`:memory:` databases and meaningless for
 * remote Turso — refusing those with the documented remote procedure.
 */
import { createClient, type Client } from "@libsql/client";
import { link, mkdtemp, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const STAGING_PREFIX = ".do-sift-backup-";
const STAGING_FILE = "snapshot.db";

export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupError";
  }
}

/** Local libSQL URLs only (file: and :memory:); remote URLs get Turso guidance. */
export function assertLocalLibsqlUrl(url: string): void {
  const u = url.trim().toLowerCase();
  if (u === ":memory:" || u.startsWith("file:")) return;
  throw new BackupError(
    `backupToFile works on local libSQL databases only (got "${url}"). For remote Turso databases use the documented procedure: turso db dump / platform snapshots (plans/007 OPS-01, ADR 0002).`,
  );
}

function escapeSqlString(value: string): string {
  return `'${value.replace(/'/gu, "''")}'`;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === "string" ? code : undefined;
}

/** Remove only the private staging directory this call created; best effort. */
async function removeStaging(stagingDir: string): Promise<void> {
  try {
    await rm(stagingDir, { recursive: true, force: true });
  } catch (error) {
    // Best effort: the backup outcome is already decided, so a cleanup failure
    // must not replace the real result or error.
    void error;
  }
}

/**
 * Write a consistent snapshot of the database to destPath without replacing
 * any existing path. The snapshot is staged in a private directory on the
 * destination filesystem, then published with an atomic no-replace hard link
 * (link fails with EEXIST instead of replacing a populated or zero-byte file;
 * SQLite's own VACUUM INTO would accept an existing zero-byte file). If the
 * destination filesystem cannot provide that guarantee, the call fails
 * explicitly and no final file appears.
 */
export async function backupToFile(client: Client, destPath: string, url?: string): Promise<void> {
  if (url !== undefined) assertLocalLibsqlUrl(url);
  const destination = resolve(destPath);
  const destinationDir = dirname(destination);
  let stagingDir: string;
  try {
    // Private (0700) directory on the same filesystem as the destination.
    stagingDir = await mkdtemp(join(destinationDir, STAGING_PREFIX));
  } catch (error) {
    const reason = errorCode(error) ?? String(error);
    throw new BackupError(
      `cannot stage backup for "${destPath}": destination directory "${destinationDir}" must exist and be writable (${reason})`,
    );
  }
  const stagingPath = join(stagingDir, STAGING_FILE);
  try {
    await client.execute(`VACUUM INTO ${escapeSqlString(stagingPath)}`);
  } catch (error) {
    await removeStaging(stagingDir);
    throw error;
  }
  try {
    // Atomic no-replace publication: hard-link the completed staging file to
    // the destination. link(2) creates the new name only if it does not exist.
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- staging file is owned by this call and destination is the caller's backup path
    await link(stagingPath, destination);
  } catch (error) {
    await removeStaging(stagingDir);
    const code = errorCode(error);
    if (code === "EEXIST") {
      throw new BackupError(
        `backup destination already exists: "${destPath}" (existing paths are never replaced)`,
      );
    }
    throw new BackupError(
      `cannot publish backup to "${destPath}" with a no-replace guarantee (filesystem error ${code ?? "unknown"}). Local backups require a destination filesystem that supports hard links on the same volume (for example NTFS, APFS, ext4, or tmpfs; FAT/exFAT and some network shares cannot provide it).`,
    );
  }
  await removeStaging(stagingDir);
}

/** Open a backup snapshot as its own client — this IS the restore. */
export function openRestore(destPath: string): Client {
  return createClient({ url: `file:${destPath.replace(/\\/gu, "/")}` });
}

async function userTables(client: Client): Promise<string[]> {
  const res = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'passages_fts_%' ORDER BY name",
  );
  return res.rows.map((r) => String(r.name));
}

/**
 * Verify a restored snapshot against the original: identical table set,
 * identical per-table row counts, and byte-identical owners registry.
 * Throws on the first divergence.
 */
export async function verifyRestore(original: Client, restored: Client): Promise<void> {
  const origTables = await userTables(original);
  const restTables = await userTables(restored);
  if (origTables.join(",") !== restTables.join(",")) {
    throw new BackupError(
      `table sets differ: original [${origTables.join(", ")}] vs restored [${restTables.join(", ")}]`,
    );
  }
  for (const table of origTables) {
    const a = await original.execute(`SELECT COUNT(*) AS n FROM "${table}"`);
    const b = await restored.execute(`SELECT COUNT(*) AS n FROM "${table}"`);
    if (Number(a.rows[0]?.n) !== Number(b.rows[0]?.n)) {
      throw new BackupError(
        `row count differs for ${table}: ${Number(a.rows[0]?.n)} vs ${Number(b.rows[0]?.n)}`,
      );
    }
  }
  const origOwners = await original.execute(
    "SELECT id, display_name, created_at FROM owners ORDER BY id",
  );
  const restOwners = await restored.execute(
    "SELECT id, display_name, created_at FROM owners ORDER BY id",
  );
  if (JSON.stringify(origOwners.rows) !== JSON.stringify(restOwners.rows)) {
    throw new BackupError("owners registry content differs after restore");
  }
}
