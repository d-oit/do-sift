/** Answer service core path, failure hygiene, exact-answer cache, cancellation, and usage reconciliation (ANS-03, ANS-04, issues #51/#52). */
import { describe, expect, it, vi } from "vitest";
import { FakeModelProvider } from "@do-sift/fake-providers";
import { BudgetService, type Repositories } from "@do-sift/storage";
import { createAnswerService, AnswerCancelledError } from "../src/index.js";
import { QUESTION, client, repos, seedEvidence, makeDeps } from "./answer-support.js";
class OversizedInputModel extends FakeModelProvider {
  override estimateInputTokens(): number {
    return 200;
  }
}

describe("answer service (ANS-03)", () => {
  it("grounded path: validates citations, stores the answer, settles the budget", async () => {
    await seedEvidence();
    const model = new FakeModelProvider({ modelId: "fixture-1" });
    const outcome = await createAnswerService(makeDeps(model)).answer({
      ownerId: "owner-a",
      question: QUESTION,
    });

    expect(outcome.evidenceOnly).toBe(false);
    expect(outcome.degraded).toBe(false);
    expect(outcome.usage?.model).toBe("fixture-1");
    expect(model.calls).toHaveLength(1); // exactly one bounded call (ADR 0006)
    expect(model.calls[0]?.passageIds).toHaveLength(2);

    const answer = await repos.answers.get("owner-a", outcome.answerId);
    expect(answer?.evidenceOnly).toBe(false);
    expect(answer?.usage?.inputTokens).toBeGreaterThan(0);
    expect(answer?.blocks[0]?.citations[0]).toBeDefined();

    const request = await repos.requests.get("owner-a", outcome.requestId ?? "");
    expect(request?.status).toBe("completed");

    // budget: one reservation + one settlement with the model's actuals
    const ledger = await client.execute(
      "SELECT kind, state, input_tokens FROM usage_ledger WHERE owner_id = 'owner-a' ORDER BY kind",
    );
    expect(ledger.rows.map((r) => `${String(r.kind)}:${String(r.state)}`)).toEqual([
      "reservation:settled",
      "settlement:settled",
    ]);
    const settlement = ledger.rows.find((r) => String(r.kind) === "settlement");
    expect(Number(settlement?.input_tokens)).toBe(answer?.usage?.inputTokens);
  });

  it("hallucination path: invalid citations degrade to evidence-only, no repair loop", async () => {
    await seedEvidence();
    const model = new FakeModelProvider({ citationBehavior: "hallucinate" });
    const outcome = await createAnswerService(makeDeps(model)).answer({
      ownerId: "owner-a",
      question: QUESTION,
    });

    expect(outcome.degraded).toBe(true);
    expect(outcome.evidenceOnly).toBe(true);
    expect(outcome.degradationReason).toBe("citation-invalid");
    expect(outcome.usage).toBeUndefined(); // no model usage presented as the answer's

    const answer = await repos.answers.get("owner-a", outcome.answerId);
    expect(answer?.evidenceOnly).toBe(true);
    // the receipts are the passages themselves, self-cited (UUID ids)
    expect(answer?.blocks).toHaveLength(2);
    for (const block of answer?.blocks ?? []) {
      const passage = await repos.passages.get("owner-a", block.citations[0] ?? "");
      expect(passage).toBeDefined(); // every citation resolves to stored evidence
    }
    expect((await repos.requests.get("owner-a", outcome.requestId ?? ""))?.status).toBe(
      "completed",
    );
  });

  it("no-evidence path: empty evidence-only answer, zero model calls", async () => {
    const model = new FakeModelProvider();
    const outcome = await createAnswerService(makeDeps(model)).answer({
      ownerId: "owner-a",
      question: "xyzzy entirely unrelated query words",
    });
    expect(outcome).toMatchObject({
      degraded: true,
      evidenceOnly: true,
      degradationReason: "no-evidence",
    });
    expect(model.calls).toHaveLength(0); // search mode discipline holds
    const answer = await repos.answers.get("owner-a", outcome.answerId);
    expect(answer?.blocks).toHaveLength(0);
  });

  it("packs passages under the input ceiling, dropping from the tail", async () => {
    await seedEvidence();
    const long =
      "bm25 weighting matters for retrieval quality and this passage repeats the term ranking many times. ".repeat(
        30,
      );
    const docId = await repos.documents.insert({
      ownerId: "owner-a",
      canonicalUrl: "https://docs.test/long",
      originalUrl: "https://docs.test/long",
      contentHash: "hash-long-passage-0001",
      fetchedAt: "2026-09-10T00:00:00Z",
      rawText: long,
    });
    await repos.passages.insert({
      ownerId: "owner-a",
      documentId: docId,
      excerpt: long,
      extractionStatus: "ok",
    });

    const model = new FakeModelProvider();
    await createAnswerService(makeDeps(model), {
      maxInputTokens: 400,
      maxOutputTokens: 64,
    }).answer({
      ownerId: "owner-a",
      question: QUESTION,
    });
    expect(model.calls[0]?.passageIds.length).toBeLessThan(3); // packed down
    expect(model.calls[0]?.passageIds.length).toBeGreaterThanOrEqual(1); // never empty
  });

  it("packing reserves the output budget from the input ceiling (ANS-02)", async () => {
    await seedEvidence();
    // Seeded prompt estimates to ~55 tokens (estimator: ceil(chars/3)).
    // Small reserve: 55 + 24 fits the 400-token ceiling → both passages go.
    const roomy = new FakeModelProvider();
    await createAnswerService(makeDeps(roomy), { maxInputTokens: 400, maxOutputTokens: 24 }).answer(
      { ownerId: "owner-a", question: QUESTION },
    );
    expect(roomy.calls[0]?.passageIds).toHaveLength(2);

    // A 350-token output reserve leaves room for one passage but not both.
    // Different question than the roomy run: otherwise ANS-04's exact-answer
    // cache serves run A's answer with zero model calls.
    const QUESTION_B = "how does the bm25 function rank?";
    const tight = new FakeModelProvider();
    await createAnswerService(makeDeps(tight), {
      maxInputTokens: 400,
      maxOutputTokens: 350,
    }).answer({ ownerId: "owner-a", question: QUESTION_B });
    expect(tight.calls[0]?.passageIds).toHaveLength(1);
    expect(tight.calls[0]?.maxOutputTokens).toBe(350); // ceiling passed through
  });
  it("returns evidence-only when no rendered passage fits, without reservation or cache reuse", async () => {
    await seedEvidence();
    const model = new OversizedInputModel();
    const deps = makeDeps(model);
    let auditCalls = 0;
    deps.onSynthesis = () => {
      auditCalls += 1;
    };
    const service = createAnswerService(deps, { maxInputTokens: 128, maxOutputTokens: 32 });

    const outcome = await service.answer({ ownerId: "owner-a", question: QUESTION });
    expect(outcome).toMatchObject({
      degraded: true,
      evidenceOnly: true,
      degradationReason: "prompt-too-large",
      cached: false,
    });
    expect(model.calls).toHaveLength(0);
    expect(auditCalls).toBe(0);
    const stored = await repos.answers.get("owner-a", outcome.answerId);
    expect(stored?.cacheKey).toBeUndefined();
    expect(stored?.blocks).toHaveLength(1);
    const ledger = await client.execute(
      "SELECT COUNT(*) AS n FROM usage_ledger WHERE owner_id = 'owner-a'",
    );
    expect(Number(ledger.rows[0]?.n)).toBe(0);

    const repeated = await service.answer({ ownerId: "owner-a", question: QUESTION });
    expect(repeated.cached).toBe(false);
    expect(model.calls).toHaveLength(0);
    const noBudgetModel = new OversizedInputModel();
    const noBudgetOutcome = await createAnswerService(makeDeps(noBudgetModel, false), {
      maxInputTokens: 128,
      maxOutputTokens: 32,
    }).answer({ ownerId: "owner-a", question: QUESTION });
    expect(noBudgetOutcome.degradationReason).toBe("prompt-too-large");
    expect(noBudgetModel.calls).toHaveLength(0);
  });

  it("keeps answers owner-scoped (cross-owner negative)", async () => {
    await seedEvidence("owner-a");
    const model = new FakeModelProvider();
    const outcome = await createAnswerService(makeDeps(model)).answer({
      ownerId: "owner-b",
      question: QUESTION,
    });
    // owner-b has no seeded evidence → no model call, evidence-only
    expect(outcome.evidenceOnly).toBe(true);
    expect(model.calls).toHaveLength(0);
    expect((await repos.answers.get("owner-a", outcome.answerId)) ?? undefined).toBeUndefined();
  });

  it("falls back to evidence-only when the model provider fails (no fabricated claims)", async () => {
    await seedEvidence();
    const model = new FakeModelProvider({ failWith: new Error("provider down") });
    const outcome = await createAnswerService(makeDeps(model)).answer({
      ownerId: "owner-a",
      question: QUESTION,
    });
    expect(outcome).toMatchObject({
      degraded: true,
      evidenceOnly: true,
      degradationReason: "model-failed",
    });
    expect(outcome.usage).toBeUndefined(); // no usage presented for a failed call
    expect(model.calls).toHaveLength(1); // one attempted call, no retry loop

    // the answer is the stored evidence, self-cited, and never cached
    const answer = await repos.answers.get("owner-a", outcome.answerId);
    expect(answer?.evidenceOnly).toBe(true);
    expect(answer?.blocks).toHaveLength(2);
    expect(answer?.cacheKey).toBeUndefined();
    for (const block of answer?.blocks ?? []) {
      expect(block.unresolved).toBeUndefined();
      expect(await repos.passages.get("owner-a", block.citations[0] ?? "")).toBeDefined();
    }
    expect((await repos.requests.get("owner-a", outcome.requestId ?? ""))?.status).toBe(
      "completed",
    );
    // the reservation was settled with zeros rather than left open
    const open = await client.execute(
      "SELECT COUNT(*) AS n FROM usage_ledger WHERE owner_id = 'owner-a' AND state = 'open'",
    );
    expect(Number(open.rows[0]?.n)).toBe(0);
  });

  it("returns evidence-only budget-exhausted output with zero model calls when the daily cap is spent", async () => {
    await seedEvidence();
    const model = new FakeModelProvider({ modelId: "fixture-1" });
    const deps = makeDeps(model);
    deps.budget = new BudgetService(client, {
      maxInputTokens: 0,
      maxOutputTokens: 0,
      maxSearchCalls: 0,
      maxFetches: 0,
    });
    let auditCalls = 0;
    deps.onSynthesis = () => {
      auditCalls += 1;
    };

    const outcome = await createAnswerService(deps).answer({
      ownerId: "owner-a",
      question: QUESTION,
    });
    expect(outcome).toMatchObject({
      cached: false,
      degraded: true,
      evidenceOnly: true,
      degradationReason: "budget-exhausted",
    });
    expect(outcome.usage).toBeUndefined();
    expect(model.calls).toHaveLength(0);
    expect(auditCalls).toBe(0);

    const stored = await repos.answers.get("owner-a", outcome.answerId);
    expect(stored?.evidenceOnly).toBe(true);
    expect(stored?.cacheKey).toBeUndefined(); // transient refusal is never cached
    expect(stored?.blocks).toHaveLength(2);
    for (const block of stored?.blocks ?? []) {
      expect(await repos.passages.get("owner-a", block.citations[0] ?? "")).toBeDefined();
    }
    expect((await repos.requests.get("owner-a", outcome.requestId ?? ""))?.status).toBe(
      "completed",
    );
    const ledger = await client.execute(
      "SELECT COUNT(*) AS n FROM usage_ledger WHERE owner_id = 'owner-a'",
    );
    expect(Number(ledger.rows[0]?.n)).toBe(0);

    const repeated = await createAnswerService(deps).answer({
      ownerId: "owner-a",
      question: QUESTION,
    });
    expect(repeated.cached).toBe(false);
    expect(repeated.degradationReason).toBe("budget-exhausted");
    expect(model.calls).toHaveLength(0);
  });

  it("flags only the claims whose citations do not resolve (per-claim honesty)", async () => {
    await seedEvidence();
    const model = new FakeModelProvider({ citationBehavior: "partial-hallucinate" });
    const outcome = await createAnswerService(makeDeps(model)).answer({
      ownerId: "owner-a",
      question: QUESTION,
    });

    expect(outcome).toMatchObject({
      degraded: true,
      evidenceOnly: false,
      degradationReason: "citation-invalid",
    });
    const answer = await repos.answers.get("owner-a", outcome.answerId);
    expect(answer?.blocks).toHaveLength(2);
    // the surviving claim keeps a verified citation
    expect(answer?.blocks[0]?.unresolved).toBeUndefined();
    expect(
      await repos.passages.get("owner-a", answer?.blocks[0]?.citations[0] ?? ""),
    ).toBeDefined();
    // the unresolved claim keeps its text but loses the fabricated citation
    expect(answer?.blocks[1]?.unresolved).toBe(true);
    expect(answer?.blocks[1]?.citations).toEqual([]);
    expect(answer?.cacheKey).toBeUndefined(); // a degraded answer is never cached
    expect((await repos.requests.get("owner-a", outcome.requestId ?? ""))?.status).toBe(
      "completed",
    );
  });

  it("settles actuals and fails request when answers.insert throws post-reservation", async () => {
    await seedEvidence();
    const model = new FakeModelProvider({ modelId: "fixture-1" });
    const deps = makeDeps(model);
    deps.repositories.answers.insert = async () => {
      throw new Error("disk full");
    };

    await expect(
      createAnswerService(deps).answer({ ownerId: "owner-a", question: QUESTION }),
    ).rejects.toThrow("disk full");

    // the request row is marked failed
    const requests = await client.execute("SELECT status FROM requests WHERE owner_id = 'owner-a'");
    expect(requests.rows.map((r) => String(r.status))).toEqual(["failed"]);

    // the budget reservation was settled with actual model usage
    const ledger = await client.execute(
      "SELECT kind, state, input_tokens FROM usage_ledger WHERE owner_id = 'owner-a' ORDER BY kind",
    );
    expect(ledger.rows.map((r) => `${String(r.kind)}:${String(r.state)}`)).toEqual([
      "reservation:settled",
      "settlement:settled",
    ]);
    const settlement = ledger.rows.find((r) => String(r.kind) === "settlement");
    expect(Number(settlement?.input_tokens)).toBeGreaterThan(0);
  });
});

describe("failure hygiene and cache safety (issues #51, #52)", () => {
  it("settles the reservation and fails the request when persisting the answer throws (#51)", async () => {
    await seedEvidence();
    const model = new FakeModelProvider();
    const brokenRepos = Object.create(repos) as Repositories;
    Object.assign(brokenRepos, {
      answers: {
        ...repos.answers,
        insert: async () => {
          throw new Error("disk full");
        },
      },
    });
    await expect(
      createAnswerService({ ...makeDeps(model), repositories: brokenRepos }).answer({
        ownerId: "owner-a",
        question: QUESTION,
      }),
    ).rejects.toThrow("disk full");

    const open = await client.execute(
      "SELECT COUNT(*) AS n FROM usage_ledger WHERE owner_id = 'owner-a' AND kind = 'reservation' AND state = 'open'",
    );
    expect(Number(open.rows[0]?.n)).toBe(0); // no permanently held reservation
    const requests = await client.execute("SELECT status FROM requests WHERE owner_id = 'owner-a'");
    expect(requests.rows.map((r) => String(r.status))).toEqual(["failed"]);
  });

  it("never serves a degraded answer from cache; the next identical question retries (#52)", async () => {
    await seedEvidence();
    const model = new FakeModelProvider({ citationBehavior: "hallucinate" });
    const svc = createAnswerService(makeDeps(model));

    const first = await svc.answer({ ownerId: "owner-a", question: QUESTION });
    expect(first.degraded).toBe(true);
    const second = await svc.answer({ ownerId: "owner-a", question: QUESTION });
    expect(second.cached).toBe(false);
    expect(model.calls).toHaveLength(2); // the model was asked again
  });
});

describe("exact-answer cache (ANS-04, D5)", () => {
  it("serves a repeat question from the cache with zero model calls", async () => {
    await seedEvidence();
    const model = new FakeModelProvider();
    const svc = createAnswerService(makeDeps(model));

    const first = await svc.answer({ ownerId: "owner-a", question: QUESTION });
    expect(first.cached).toBe(false);
    const ledgerAfterFirst = await client.execute("SELECT COUNT(*) AS n FROM usage_ledger");

    const second = await svc.answer({
      ownerId: "owner-a",
      question: "  How does FTS5 ranking work?  ",
    });
    expect(second.cached).toBe(true);
    expect(second.answerId).toBe(first.answerId); // normalization made these the same question
    expect(model.calls).toHaveLength(1); // nothing re-ran
    const ledgerAfterSecond = await client.execute("SELECT COUNT(*) AS n FROM usage_ledger");
    expect(Number(ledgerAfterSecond.rows[0]?.n)).toBe(Number(ledgerAfterFirst.rows[0]?.n));
  });

  it("never shares a cache entry across owners", async () => {
    await seedEvidence("owner-a");
    await seedEvidence("owner-b");
    const model = new FakeModelProvider();
    const svc = createAnswerService(makeDeps(model));
    await svc.answer({ ownerId: "owner-a", question: QUESTION });
    const forB = await svc.answer({ ownerId: "owner-b", question: QUESTION });
    expect(forB.cached).toBe(false); // identical question, different owner → miss
    expect(model.calls).toHaveLength(2);
  });

  it("misses when source versions change (new evidence = new answer)", async () => {
    await seedEvidence();
    const model = new FakeModelProvider();
    const svc = createAnswerService(makeDeps(model));
    await svc.answer({ ownerId: "owner-a", question: QUESTION });

    const docId = await repos.documents.insert({
      ownerId: "owner-a",
      canonicalUrl: "https://docs.test/fts5-v2",
      originalUrl: "https://docs.test/fts5-v2",
      contentHash: "hash-updated-source-009",
      fetchedAt: "2026-09-11T00:00:00Z",
      rawText: "updated",
    });
    await repos.passages.insert({
      ownerId: "owner-a",
      documentId: docId,
      excerpt: "Updated bm25 documentation adds ranking details for FTS5 queries.",
      extractionStatus: "ok",
    });
    const second = await svc.answer({ ownerId: "owner-a", question: QUESTION });
    expect(second.cached).toBe(false); // source versions changed
    expect(model.calls).toHaveLength(2);
  });

  it("misses when the model identity changes, then repeats with zero calls (#266)", async () => {
    await seedEvidence();
    const first = new FakeModelProvider({ modelId: "fixture-1" });
    const firstOutcome = await createAnswerService(makeDeps(first)).answer({
      ownerId: "owner-a",
      question: QUESTION,
    });
    expect(firstOutcome.cached).toBe(false);
    expect(firstOutcome.usage?.model).toBe("fixture-1");

    // same owner+question+evidence, different model: the cached receipt from
    // fixture-1 must not serve (the key carries the model identity now).
    const second = new FakeModelProvider({ modelId: "fixture-2" });
    const secondOutcome = await createAnswerService(makeDeps(second)).answer({
      ownerId: "owner-a",
      question: QUESTION,
    });
    expect(secondOutcome.cached).toBe(false);
    expect(second.calls).toHaveLength(1);
    expect(secondOutcome.usage?.model).toBe("fixture-2");

    const repeat = await createAnswerService(makeDeps(second)).answer({
      ownerId: "owner-a",
      question: QUESTION,
    });
    expect(repeat.cached).toBe(true);
    expect(repeat.answerId).toBe(secondOutcome.answerId);
    expect(second.calls).toHaveLength(1); // repeat made zero calls
  });

  it("misses when the packed evidence grows within one document, then repeats (#266)", async () => {
    await seedEvidence(); // two passages, one document, one content hash
    const tight = new FakeModelProvider();
    const first = await createAnswerService(makeDeps(tight), { maxPassages: 1 }).answer({
      ownerId: "owner-a",
      question: QUESTION,
    });
    expect(first.cached).toBe(false);
    expect(tight.calls[0]?.passageIds).toHaveLength(1);

    // a larger pack over the SAME document changes the effective evidence
    // even though the sorted content-hash set is identical
    const wide = new FakeModelProvider();
    const second = await createAnswerService(makeDeps(wide), { maxPassages: 2 }).answer({
      ownerId: "owner-a",
      question: QUESTION,
    });
    expect(second.cached).toBe(false);
    expect(wide.calls).toHaveLength(1);
    expect(wide.calls[0]?.passageIds).toHaveLength(2);

    const repeat = await createAnswerService(makeDeps(wide), { maxPassages: 2 }).answer({
      ownerId: "owner-a",
      question: QUESTION,
    });
    expect(repeat.cached).toBe(true);
    expect(repeat.answerId).toBe(second.answerId);
    expect(wide.calls).toHaveLength(1); // repeat made zero calls
  });

  it("misses when a same-hash document appears at a different source URL (#266)", async () => {
    await seedEvidence();
    const model = new FakeModelProvider();
    const svc = createAnswerService(makeDeps(model));
    const first = await svc.answer({ ownerId: "owner-a", question: QUESTION });
    expect(first.cached).toBe(false);

    // identical content hash, different URL: a new document row with its own
    // passages — the packed set (and its fingerprints) changed
    const mirrorDocId = await repos.documents.insert({
      ownerId: "owner-a",
      canonicalUrl: "https://mirror.test/fts5",
      originalUrl: "https://mirror.test/fts5",
      contentHash: "hash-fts5-ranking-0001",
      fetchedAt: "2026-09-10T00:00:00Z",
      rawText: "FTS5 ranking",
    });
    await repos.passages.insert({
      ownerId: "owner-a",
      documentId: mirrorDocId,
      excerpt: "The bm25 function weighs rarer terms more heavily in the ranking.",
      extractionStatus: "ok",
    });
    const second = await svc.answer({ ownerId: "owner-a", question: QUESTION });
    expect(second.cached).toBe(false); // packed evidence changed, hashes did not
    expect(model.calls).toHaveLength(2);
  });

  it("degrades a cache hit whose citations no longer resolve, with zero model calls (#266)", async () => {
    await seedEvidence();
    const model = new FakeModelProvider();
    const svc = createAnswerService(makeDeps(model));
    const first = await svc.answer({ ownerId: "owner-a", question: QUESTION });
    expect(first.cached).toBe(false);

    const degeneratingRepos = Object.create(repos) as Repositories;
    Object.assign(degeneratingRepos, {
      passages: {
        ...repos.passages,
        existingIds: async () => new Set<string>(), // every citation dangles
      },
    });
    const outcome = await createAnswerService({
      ...makeDeps(model),
      repositories: degeneratingRepos,
    }).answer({ ownerId: "owner-a", question: QUESTION });
    expect(outcome).toMatchObject({
      degraded: true,
      evidenceOnly: true,
      degradationReason: "citation-invalid",
      cached: true, // nothing re-ran
    });
    expect(outcome.usage).toBeUndefined();
    expect(model.calls).toHaveLength(1); // no synthesis on the degraded hit
  });

  it("misses when promptRevision changes (ANS-11 framing = new prompt, ANS-12)", async () => {
    await seedEvidence();
    // Rows cached under the pre-ANS-11 prompt revision must never serve.
    const old = createAnswerService(makeDeps(new FakeModelProvider()), {
      revisions: { promptRevision: "pr1" },
    });
    const first = await old.answer({ ownerId: "owner-a", question: QUESTION });
    expect(first.cached).toBe(false);

    const model = new FakeModelProvider();
    const fresh = createAnswerService(makeDeps(model)); // default revision
    const second = await fresh.answer({ ownerId: "owner-a", question: QUESTION });
    expect(second.cached).toBe(false); // the bump lands with the framing change
    expect(model.calls).toHaveLength(1);

    const third = await createAnswerService(makeDeps(model)).answer({
      ownerId: "owner-a",
      question: QUESTION,
    });
    expect(third.cached).toBe(true); // same revision → cache holds
  });

  it("does not serve degraded answers from cache (retries model on subsequent question)", async () => {
    await seedEvidence();
    // First call: model produces invalid citations -> answer degrades to evidence-only
    const model1 = new FakeModelProvider({ citationBehavior: "hallucinate" });
    const svc1 = createAnswerService(makeDeps(model1));
    const first = await svc1.answer({ ownerId: "owner-a", question: QUESTION });

    expect(first.cached).toBe(false);
    expect(first.degraded).toBe(true);
    expect(first.evidenceOnly).toBe(true);

    const storedFirst = await repos.answers.get("owner-a", first.answerId);
    expect(storedFirst?.cacheKey).toBeUndefined();

    // Second call with a grounded model: must NOT hit cache, retries model and succeeds
    const model2 = new FakeModelProvider({ citationBehavior: "grounded" });
    const svc2 = createAnswerService(makeDeps(model2));
    const second = await svc2.answer({ ownerId: "owner-a", question: QUESTION });

    expect(second.cached).toBe(false);
    expect(second.degraded).toBe(false);
    expect(second.evidenceOnly).toBe(false);
    expect(model2.calls).toHaveLength(1);
  });
});

describe("cancellation (ANS-04)", () => {
  it("refuses pre-aborted calls and closes the request as failed", async () => {
    await seedEvidence();
    const model = new FakeModelProvider();
    const controller = new AbortController();
    controller.abort();
    await expect(
      createAnswerService(makeDeps(model)).answer(
        { ownerId: "owner-a", question: QUESTION },
        controller.signal,
      ),
    ).rejects.toBeInstanceOf(AnswerCancelledError);
    expect(model.calls).toHaveLength(0);
    // abort fires before any booking: no request row, no ledger rows
    const requests = await client.execute("SELECT status FROM requests WHERE owner_id = 'owner-a'");
    expect(requests.rows).toHaveLength(0);
    const ledger = await client.execute("SELECT COUNT(*) AS n FROM usage_ledger");
    expect(Number(ledger.rows[0]?.n)).toBe(0);
  });
});

describe("usage reconciliation (ANS-04)", () => {
  it("reports overruns honestly when provider-reported usage exceeds the reservation", async () => {
    await seedEvidence();
    // provider reports 9000 input tokens against a 4000 reservation
    const model = new FakeModelProvider({
      usage: { inputTokens: 9000, outputTokens: 100 },
    });
    const outcome = await createAnswerService(makeDeps(model)).answer({
      ownerId: "owner-a",
      question: QUESTION,
    });
    expect(outcome.reconciliation).toMatchObject({
      overrun: true,
      deltaInput: 5000,
      deltaOutput: -600, // 100 actual vs 700 reserved: under, not an overrun
    });
    // the answer still stored the provider-reported usage
    const answer = await repos.answers.get("owner-a", outcome.answerId);
    expect(answer?.usage?.inputTokens).toBe(9000);
    expect(answer?.usage?.estimated).toBe(false);
  });

  it("reports no overrun when actuals fit the reservation", async () => {
    await seedEvidence();
    const model = new FakeModelProvider();
    const outcome = await createAnswerService(makeDeps(model)).answer({
      ownerId: "owner-a",
      question: QUESTION,
    });
    expect(outcome.reconciliation?.overrun).toBe(false);
  });

  it("settles actual usage when a slow model finishes after the reservation deadline", async () => {
    await seedEvidence();
    const model = new FakeModelProvider({
      modelId: "slow-model",
      usage: { inputTokens: 900, outputTokens: 120 },
    });
    const complete = model.complete.bind(model);
    let now = Date.parse("2026-09-11T12:00:00.000Z");
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      model.complete = async (request, signal) => {
        now += 31_000; // slower than the 30s reservation deadline
        return complete(request, signal);
      };
      const outcome = await createAnswerService(makeDeps(model)).answer({
        ownerId: "owner-a",
        question: QUESTION,
      });
      expect(outcome).toMatchObject({
        cached: false,
        degraded: false,
        evidenceOnly: false,
        reconciliation: { overrun: false },
      });
      expect((await repos.requests.get("owner-a", outcome.requestId ?? ""))?.status).toBe(
        "completed",
      );
      const ledger = await client.execute(
        "SELECT kind, state, input_tokens, output_tokens FROM usage_ledger WHERE owner_id = 'owner-a' ORDER BY kind",
      );
      expect(ledger.rows.map((r) => `${String(r.kind)}:${String(r.state)}`)).toEqual([
        "reservation:settled",
        "settlement:settled",
      ]);
      const settlement = ledger.rows.find((r) => String(r.kind) === "settlement");
      expect(Number(settlement?.input_tokens)).toBe(900);
      expect(Number(settlement?.output_tokens)).toBe(120);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
