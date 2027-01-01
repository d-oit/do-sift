import { createClient, type Client } from "@libsql/client";
import type * as NodeFsPromises from "node:fs/promises";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BackupError,
  Repositories,
  applyMigrations,
  assertLocalLibsqlUrl,
  backupToFile,
  loadMigrations,
  openRestore,
  verifyRestore,
} from "../src/index.js";

const publishControl = vi.hoisted(() => ({
  failLink: null as NodeJS.ErrnoException | null,
  stagedHeader: "",
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>();
  return {
    ...actual,
    link: async (
      existingPath: Parameters<typeof actual.link>[0],
      newPath: Parameters<typeof actual.link>[1],
    ) => {
      if (publishControl.failLink !== null) {
        const failure = publishControl.failLink;
        publishControl.failLink = null;
        publishControl.stagedHeader = (await actual.readFile(existingPath))
          .subarray(0, 15)
          .toString("utf8");
        throw failure;
      }
      return actual.link(existingPath, newPath);
    },
  };
});

const WORK = mkdtempSync(join(tmpdir(), "ds-backup-"));
afterAll(() => {
  // Windows can hold SQLite handles briefly past close(); a failed temp-dir
  // cleanup is cosmetic (the OS clears %TEMP%) and must not fail the suite
  try {
    rmSync(WORK, { recursive: true, force: true });
  } catch {
    /* tolerated */
  }
});

function stagingDirs(): string[] {
  return readdirSync(WORK).filter((name) => name.startsWith(".do-sift-backup-"));
}

function injectedLinkError(code: string, message: string): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code });
}

let client: Client;
let repos: Repositories;

beforeEach(async () => {
  publishControl.failLink = null;
  publishControl.stagedHeader = "";
  client = createClient({ url: ":memory:" });
  await applyMigrations(client, loadMigrations("migrations"));
  repos = new Repositories(client);
  await repos.owners.ensure("owner-a", "Owner A");
  const docId = await repos.documents.insert({
    ownerId: "owner-a",
    canonicalUrl: "https://example.test/doc",
    originalUrl: "https://example.test/doc",
    contentHash: "hash-backup-00000001",
    fetchedAt: "2026-09-13T00:00:00Z",
    rawText: "backup rehearsal body",
  });
  await repos.passages.insert({
    ownerId: "owner-a",
    documentId: docId,
    excerpt: "A passage of evidence that must survive backup and restore.",
    extractionStatus: "ok",
  });
  const requestId = await repos.requests.create("owner-a", "answer", "question?");
  await repos.answers.insert({
    ownerId: "owner-a",
    requestId,
    blocks: [{ kind: "paragraph", text: "answer text", citations: [] }],
    evidenceOnly: false,
    cacheKey: "ans:v1:backup01",
  });
});

describe("backupToFile + verifyRestore (OPS-01)", () => {
  it("produces a snapshot that verifies against the live database", async () => {
    const dest = join(WORK, "snapshot-1.db");
    await backupToFile(client, dest, ":memory:");
    const restored = openRestore(dest);
    try {
      await verifyRestore(client, restored);
      // spot check: the answer survived with its content
      const answers = await restored.execute("SELECT blocks_json FROM answers");
      expect(String(answers.rows[0]?.blocks_json)).toContain("answer text");
    } finally {
      restored.close();
    }
  });

  it("post-backup mutations do not leak into the snapshot", async () => {
    const dest = join(WORK, "snapshot-2.db");
    await backupToFile(client, dest, ":memory:");
    await repos.owners.ensure("owner-late", "Created after backup");
    const restored = openRestore(dest);
    try {
      await verifyRestore(client, restored).then(
        () => expect.unreachable("verify should fail: tables/counts diverged after backup"),
        (e: unknown) => expect(e).toBeInstanceOf(BackupError),
      );
      const owners = await restored.execute("SELECT COUNT(*) AS n FROM owners");
      expect(Number(owners.rows[0]?.n)).toBe(1); // only the pre-backup owner
    } finally {
      restored.close();
    }
  });

  it("preserves populated and zero-byte existing destinations byte-for-byte", async () => {
    const populated = join(WORK, "snapshot-populated.db");
    const populatedBytes = Buffer.from("existing populated bytes that must not change");
    writeFileSync(populated, populatedBytes);
    await expect(backupToFile(client, populated, ":memory:")).rejects.toThrow(BackupError);
    expect(readFileSync(populated).equals(populatedBytes)).toBe(true);

    const empty = join(WORK, "snapshot-empty.db");
    writeFileSync(empty, "");
    await expect(backupToFile(client, empty, ":memory:")).rejects.toThrow(BackupError);
    expect(statSync(empty).size).toBe(0);
    expect(readFileSync(empty).equals(Buffer.alloc(0))).toBe(true);
    expect(stagingDirs()).toEqual([]);
  });

  it("publishes exactly one readable snapshot when two writers race for one path", async () => {
    const dest = join(WORK, "snapshot-race.db");
    const second = createClient({ url: ":memory:" });
    await applyMigrations(second, loadMigrations("migrations"));
    await new Repositories(second).owners.ensure("owner-race", "Owner Race");
    try {
      const results = await Promise.allSettled([
        backupToFile(client, dest, ":memory:"),
        backupToFile(second, dest, ":memory:"),
      ]);
      const fulfilled = results.filter((result) => result.status === "fulfilled");
      const rejected = results.filter((result) => result.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      const loser = rejected[0];
      if (loser?.status !== "rejected") expect.unreachable("expected one rejected writer");
      expect(loser.reason).toBeInstanceOf(BackupError);
      expect(String((loser.reason as Error).message)).toMatch(/already exists/);

      const restored = openRestore(dest);
      try {
        const integrity = await restored.execute("PRAGMA integrity_check");
        expect(String(integrity.rows[0]?.integrity_check)).toBe("ok");
        const owners = await restored.execute("SELECT display_name FROM owners");
        expect(["Owner A", "Owner Race"]).toContain(String(owners.rows[0]?.display_name));
      } finally {
        restored.close();
      }
      expect(stagingDirs()).toEqual([]);
    } finally {
      second.close();
    }
  });

  it("leaves no final file and cleans staging when publication fails after staging", async () => {
    const dest = join(WORK, "snapshot-injected.db");
    publishControl.failLink = injectedLinkError("EIO", "injected failure before publication");
    await expect(backupToFile(client, dest, ":memory:")).rejects.toThrow(/EIO/);
    // the failure happened after a complete SQLite snapshot was staged
    expect(publishControl.stagedHeader).toBe("SQLite format 3");
    expect(existsSync(dest)).toBe(false);
    expect(stagingDirs()).toEqual([]);
  });

  it("fails explicitly when the filesystem cannot guarantee no-replace publication", async () => {
    const dest = join(WORK, "snapshot-unsupported.db");
    publishControl.failLink = injectedLinkError("EPERM", "hard links are not supported");
    await expect(backupToFile(client, dest, ":memory:")).rejects.toThrow(/hard links|no-replace/iu);
    expect(existsSync(dest)).toBe(false);
    expect(stagingDirs()).toEqual([]);
  });

  it("cleans up its staging directory when snapshot creation fails", async () => {
    const failing = {
      execute: async () => {
        throw new Error("vacuum failed");
      },
    } as unknown as Client;
    const dest = join(WORK, "snapshot-vacuum-failure.db");
    await expect(backupToFile(failing, dest, ":memory:")).rejects.toThrow("vacuum failed");
    expect(existsSync(dest)).toBe(false);
    expect(stagingDirs()).toEqual([]);
  });

  it("refuses remote database URLs with Turso guidance", async () => {
    await expect(
      backupToFile(client, join(WORK, "x.db"), "libsql://my-db.turso.io"),
    ).rejects.toThrow(/turso db dump/);
    expect(assertLocalLibsqlUrl("file:local.db")).toBeUndefined();
    expect(assertLocalLibsqlUrl(":memory:")).toBeUndefined();
    expect(() => assertLocalLibsqlUrl("https://db.example.test")).toThrow(BackupError);
  });
});

describe("full restore rehearsal (delete the original, restore from backup)", () => {
  it("survives total loss of the original database file", async () => {
    const dbPath = join(WORK, "original.db");
    const fileDb = createClient({ url: `file:${dbPath.replace(/\\/gu, "/")}` });
    await applyMigrations(fileDb, loadMigrations("migrations"));
    const fileRepos = new Repositories(fileDb);
    await fileRepos.owners.ensure("owner-live", "Live Owner");
    const docId = await fileRepos.documents.insert({
      ownerId: "owner-live",
      canonicalUrl: "https://example.test/live",
      originalUrl: "https://example.test/live",
      contentHash: "hash-live-000000001",
      fetchedAt: "2026-09-13T00:00:00Z",
      rawText: "live body",
    });
    await fileRepos.passages.insert({
      ownerId: "owner-live",
      documentId: docId,
      excerpt: "Live evidence written before the backup was taken.",
      extractionStatus: "ok",
    });

    const backupPath = join(WORK, "rehearsal-backup.db");
    await backupToFile(fileDb, backupPath, `file:${dbPath.replace(/\\/gu, "/")}`);
    await fileDb.close(); // release the handle BEFORE simulating total loss

    // total loss: the original file is gone. On Windows the handle can
    // outlive close() briefly (EPERM) — the simulation then treats the
    // original as ABANDONED rather than deleted; the rehearsal substance
    // is identical: the snapshot alone must contain everything.
    try {
      rmSync(dbPath, { force: true });
    } catch {
      /* tolerated: logical loss */
    }

    // restore = open the snapshot; the data survives (verified directly —
    // the original no longer exists to compare against)
    const restored = openRestore(backupPath);
    try {
      const owners = await restored.execute("SELECT display_name FROM owners");
      expect(owners.rows.map((r) => String(r.display_name))).toEqual(["Live Owner"]);
      const passages = await restored.execute("SELECT excerpt FROM passages");
      expect(String(passages.rows[0]?.excerpt)).toContain("Live evidence");
      const fts = await restored.execute(
        "SELECT excerpt FROM passages_fts WHERE passages_fts MATCH 'evidence'",
      );
      expect(fts.rows).toHaveLength(1); // the FTS index snapshot works too
    } finally {
      await restored.close();
    }
  });
});
