/**
 * dev-harness CLI tests, shard 3 of 3: staleness and --only/--json
 * (DSH-07/DSH-08, plan 010). Includes the one deliberate real-sensor run.
 * See cli-support.ts for why the CLI tests are sharded.
 */
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendEvent,
  computeSetFingerprint,
  readEvents,
  SENSOR_DEFS,
  sha256Hex,
} from "../index.js";
import { REPO_ROOT, cleanupStateDirs, makeStateDir, runCli } from "./cli-support.js";

afterEach(cleanupStateDirs);

describe("dev-harness CLI (DSH-07/DSH-08): staleness and --only/--json", () => {
  // ---- DSH-07/DSH-08 (plan 010): staleness + --only/--json ------------------

  const FEEDBACK_SENSORS = SENSOR_DEFS.filter((d) => d.sets.includes("feedback")).map(
    (d) => d.name,
  );
  const NOW = "2026-01-01T00:00:00.000Z";

  async function seedPass(dir: string, workspaceSha256?: string): Promise<void> {
    for (const name of FEEDBACK_SENSORS) {
      await appendEvent(dir, {
        kind: "sensor_result",
        atUtc: NOW,
        actor: "cli",
        sensor: name,
        status: "pass",
        exitCode: 0,
        durationMs: 1,
        ...(workspaceSha256 === undefined ? {} : { workspaceSha256 }),
      });
    }
  }

  it("status flags STALE when the recorded fingerprint differs from the current tree", async () => {
    const dir = await makeStateDir();
    await seedPass(dir, sha256Hex("not-the-real-working-tree"));
    const res = runCli(["status", "--set", "feedback", "--state-dir", dir]);
    expect(res.status).toBe(1); // stale is not green
    expect(res.stdout).toContain("STALE  format");
    expect(res.stdout).toContain("STALE  skills");
    expect(res.stdout).toContain("status: stale");
    expect(res.stderr).not.toContain("dev-harness:");
  });

  it("status stays green for pre-fingerprint receipts (backward compatible)", async () => {
    const dir = await makeStateDir();
    await seedPass(dir); // no workspaceSha256: pre-DSH-07 events
    const res = runCli(["status", "--set", "feedback", "--state-dir", dir]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("PASS  format");
    expect(res.stdout).toContain("status: green");
    expect(res.stdout).not.toContain("STALE");
  });

  it("status flags red and exits 1 when an evidence receipt is malformed or uses unknown schema version", async () => {
    const dir = await makeStateDir();
    await seedPass(dir);
    await writeFile(
      join(dir, "evidence.feedback.json"),
      JSON.stringify({ schemaVersion: 99, set: "feedback" }),
    );
    const res = runCli(["status", "--set", "feedback", "--state-dir", dir]);
    expect(res.status).toBe(1);
    expect(res.stdout).toContain("status: red");
    expect(res.stdout).toContain("malformed or uses an unknown schema version");
  });

  it("verify --json --only skills runs one real sensor and prints the receipt (DSH-08)", async () => {
    const dir = await makeStateDir();
    // Deliberate deviation from plan 008's "no real sensors" CLI-test rule,
    // sanctioned by plan 010: exactly one fast real sensor (~1s) closes the
    // deferred "--json needs a real sensor run" coverage gap.
    const res = runCli([
      "verify",
      "--json",
      "--set",
      "feedback",
      "--only",
      "skills",
      "--state-dir",
      dir,
    ]);
    expect(res.status).toBe(0);
    expect(res.stderr).not.toContain("dev-harness:");
    const report = JSON.parse(res.stdout) as {
      schemaVersion: number;
      set: string;
      verdict: string;
      workspaceSha256?: string;
      sensors: Array<{ name: string; status: string }>;
    };
    expect(report.schemaVersion).toBe(1);
    expect(report.set).toBe("feedback");
    expect(report.verdict).toBe("green");
    expect(report.sensors).toHaveLength(1);
    expect(report.sensors[0]).toMatchObject({ name: "skills", status: "pass" });
    expect(report.workspaceSha256).toMatch(/^[0-9a-f]{64}$/u);
  });

  describe("DSH-09: one set's pass never stands in for another's", () => {
    const VERIFICATION_ONLY = SENSOR_DEFS.filter(
      (d) => d.sets.includes("verification") && !d.sets.includes("feedback"),
    ).map((d) => d.name);
    const SHARED = SENSOR_DEFS.filter(
      (d) => d.sets.includes("verification") && d.sets.includes("feedback"),
    ).map((d) => d.name);
    if (SHARED.length === 0 || VERIFICATION_ONLY.length === 0) {
      throw new Error("expected shared and verification-only sensors");
    }
    /**
     * The real per-set fingerprint, so seeded passes are not stale by accident.
     * It must be computed from the same root the spawned CLI runs in.
     */
    const current = (set: "feedback" | "verification"): string | undefined =>
      computeSetFingerprint(set, REPO_ROOT);

    async function seedSet(
      dir: string,
      set: "feedback" | "verification",
      sensors: readonly string[],
      status: "pass" | "fail" = "pass",
      at = NOW,
      workspaceSha256 = current(set),
    ): Promise<void> {
      for (const sensor of sensors) {
        await appendEvent(dir, {
          kind: "sensor_result",
          atUtc: at,
          actor: "cli",
          sensor,
          status,
          exitCode: status === "pass" ? 0 : 1,
          durationMs: 1,
          ...(workspaceSha256 === undefined ? {} : { workspaceSha256 }),
          set,
        });
      }
    }

    async function seedVerification(dir: string): Promise<void> {
      await seedSet(dir, "verification", [...SHARED, ...VERIFICATION_ONLY]);
    }

    it("ignores a later foreign pass, in either direction", async () => {
      const dir = await makeStateDir();
      await seedVerification(dir);
      await seedSet(dir, "feedback", SHARED);
      const res = runCli(["status", "--set", "verification", "--state-dir", dir]);
      expect(res.status, res.stdout).toBe(0);
      expect(res.stdout).toContain("status: green");
      expect(res.stdout).not.toContain("STALE");

      // The reverse order: a full verification run first, then the feedback pass.
      const reversed = await makeStateDir();
      await seedVerification(reversed);
      await seedSet(reversed, "feedback", SHARED);
      const feedback = runCli(["status", "--set", "feedback", "--state-dir", reversed]);
      expect(feedback.status, feedback.stdout).toBe(0);
    });

    it("a lone foreign pass cannot fill a missing member", async () => {
      const dir = await makeStateDir();
      const missing = VERIFICATION_ONLY[0] ?? "";
      await seedSet(dir, "verification", [
        ...SHARED,
        ...VERIFICATION_ONLY.filter((n) => n !== missing),
      ]);
      await seedSet(dir, "feedback", [missing]);
      const res = runCli(["status", "--set", "verification", "--state-dir", dir]);
      expect(res.status).toBe(1);
      expect(res.stdout).toContain("MISSING  " + missing);
    });

    it("a newer foreign failure still blocks until the set has its own pass", async () => {
      const dir = await makeStateDir();
      await seedVerification(dir);
      await seedSet(dir, "feedback", SHARED, "fail", "2026-01-02T00:00:00.000Z");
      const red = runCli(["status", "--set", "verification", "--state-dir", dir]);
      expect(red.status).toBe(1);
      expect(red.stdout).toContain("FAIL  " + (SHARED[0] ?? ""));

      await seedSet(dir, "verification", SHARED, "pass", "2026-01-03T00:00:00.000Z");
      const recovered = runCli(["status", "--set", "verification", "--state-dir", dir]);
      expect(recovered.status, recovered.stdout).toBe(0);
    });

    it("still flags a changed fingerprint as stale", async () => {
      const dir = await makeStateDir();
      await seedVerification(dir);
      await seedSet(
        dir,
        "verification",
        [SHARED[0] ?? ""],
        "pass",
        "2026-01-04T00:00:00.000Z",
        sha256Hex("different-tree"),
      );
      const res = runCli(["status", "--set", "verification", "--state-dir", dir]);
      expect(res.status).toBe(1);
      expect(res.stdout).toContain("STALE");
    });

    it("treats a present report naming another set as red", async () => {
      const dir = await makeStateDir();
      await seedVerification(dir);
      await writeFile(
        join(dir, "evidence.verification.json"),
        JSON.stringify({
          schemaVersion: 1,
          set: "feedback",
          startedAtUtc: NOW,
          finishedAtUtc: NOW,
          sensors: [],
          failed: [],
          verdict: "green",
        }),
      );
      const res = runCli(["status", "--set", "verification", "--state-dir", dir]);
      expect(res.status).toBe(1);
      expect(res.stdout).toContain("status: red");
    });

    it("stamps --only runs with their set and keeps mixed legacy logs readable", async () => {
      const dir = await makeStateDir();
      // Legacy event: no set field, no fingerprint.
      await appendEvent(dir, {
        kind: "sensor_result",
        atUtc: NOW,
        actor: "cli",
        sensor: "skills",
        status: "pass",
        exitCode: 0,
        durationMs: 1,
      });
      const only = runCli(["verify", "--set", "feedback", "--only", "skills", "--state-dir", dir]);
      expect(only.status, only.stderr).toBe(0);
      const events = await readEvents(dir);
      expect(events.at(-1)).toMatchObject({ sensor: "skills", set: "feedback" });
      expect(events[0]?.set).toBeUndefined();
      const status = runCli(["status", "--set", "verification", "--state-dir", dir]);
      expect(status.stdout).toContain("MISSING");
    });

    it("rejects a tampered set value on read", async () => {
      const dir = await makeStateDir();
      await appendEvent(dir, {
        kind: "sensor_result",
        atUtc: NOW,
        actor: "cli",
        sensor: "skills",
        status: "pass",
        exitCode: 0,
        durationMs: 1,
        set: "feedback",
      });
      const path = join(dir, "events.jsonl");
      const tampered = readFileSync(path, "utf8").replace('"feedback"', '"bogus"');
      await writeFile(path, tampered);
      const res = runCli(["status", "--set", "feedback", "--state-dir", dir]);
      expect(res.status).toBe(2);
      expect(res.stderr).toContain("dev-harness:");
    });

    it("keeps the global three-strike halt regardless of set", async () => {
      const dir = await makeStateDir();
      const sensor = SHARED[0] ?? "";
      for (let i = 0; i < 3; i++) {
        await appendEvent(dir, {
          kind: "sensor_result",
          atUtc: `2026-01-0${i + 1}T00:00:00.000Z`,
          actor: "cli",
          sensor,
          status: "fail",
          exitCode: 1,
          durationMs: 1,
          set: i === 0 ? "verification" : "feedback",
        });
      }
      for (const set of ["feedback", "verification"] as const) {
        const res = runCli(["status", "--set", set, "--state-dir", dir]);
        expect(res.stdout, set).toContain(`halted: ${sensor} (streak 3)`);
      }
    });
  });

  it("verify --only with a non-member of the set is a usage error (DSH-08)", async () => {
    const dir = await makeStateDir();
    const res = runCli(["verify", "--only", "evals", "--set", "feedback", "--state-dir", dir]);
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("dev-harness:");
    expect(res.stdout).toBe("");
  });
});
