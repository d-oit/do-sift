/** Research harness plugin. Passage helpers live in passages.ts; this module composes the run. */
import { createHash } from "node:crypto";
import {
  SearchLimits,
  SearchQuery,
  isSiteDenied,
  type SearchHit,
  type SearchProvider,
} from "@do-sift/contracts";
import type { PluginContext, PluginInstance } from "@do-sift/kernel";
import {
  backfillPassageEmbeddings,
  backfillPassageNoiseClasses,
  cosineSimilarity,
  type PassageInput,
} from "@do-sift/storage";
import type { BudgetService, DocumentInput, Repositories, TextEmbedder } from "@do-sift/storage";
import {
  classifyNoise,
  extractPassages,
  hostOf,
  isAbortError,
  positiveInt,
  throwIfAborted,
} from "./passages.js";
export { extractPassages } from "./passages.js";
export { classifyNoise } from "./passages.js";
export interface ResearchHarnessConfig {
  maxHits?: unknown;
  maxFetches?: unknown;
}

export interface PageContent {
  text: string;
  contentType: string;
}

export interface ResearchSourceEvent {
  url: string;
  title?: string | undefined;
  passageCount: number;
  /** #158 RSC-03: the run's request row (ANS-07) — every receipt is
   * attributable to its run even when forwarded across a bus or SSE. */
  requestId: string;
  /** SRC-14: the raw store-time similarity receipt (undefined without
   * an embedder). The RUNTIME decides prominence — the floor is the
   * composition's option, not the harness's. */
  relevanceScore?: number | undefined;
}

export interface ResearchHarnessDeps {
  search: SearchProvider;
  /** Host-provided fetch path (safeFetch-bound). Throws on refusal/failure. */
  fetchPage: (url: string, signal?: AbortSignal) => Promise<PageContent>;
  repositories: Repositories;
  /** When present, the run reserves budget before and settles after. */
  budget?: BudgetService | undefined;
  /**
   * Extraction plugin output (SRC-03). When present it replaces the
   * built-in paragraph splitter; status flows into passage rows.
   */
  extract?: ((text: string) => Array<{ text: string; status: "ok" | "partial" }>) | undefined;
  /**
   * When present, newly stored passages are embedded for hybrid retrieval
   * (RET-03, ADR 0009): a backfill runs after storage and `embedded` counts
   * the newly indexed passages. Local ONNX inference — no external calls, no
   * ledger activity. An embedder failure never fails the run: it emits
   * "research.embeddings-failed" and leaves `embedded` undefined (the
   * passages stay retrievable via bm25).
   */
  embedder?: TextEmbedder | undefined;
}

export interface ResearchRunSummary {
  ownerId: string;
  question: string;
  hits: number;
  denied: number;
  /** Outbound fetch attempts started (successful or failed). */
  fetches: number;
  fetchErrors: number;
  skippedBudget: number;
  documentsStored: number;
  /** SRC-25: stored URLs reused instead of re-fetched this run. */
  documentsReused: number;
  passagesStored: number;
  budgetReservationId?: string | undefined;
  /** Newly embedded passages (RET-03); undefined with no embedder or on failure. */
  embedded?: number | undefined;
  /** Legacy passages classified by the SRC-13 backfill this run; undefined on failure. */
  noiseBackfilled?: number | undefined;
  /**
   * SRC-17: per-provider sub-search outcomes for this run's search call
   * (merged compositions only; undefined for single-provider runs). The
   * health receipt makes survivor-degradation first-class in run
   * summaries instead of provenance-only.
   */
  providerHealth?: Array<{ provider: string; ok: boolean; error?: string | undefined }> | undefined;
  /** The run's request row (ANS-07): documents link to it; failed runs fail it. */
  requestId?: string | undefined;
}

export interface ResearchHarnessInstance extends PluginInstance {
  run(
    task: {
      ownerId: string;
      question: string;
      /** Per-run source hook (SRC-05 SSE): the only delivery channel. */
      onSource?: ((source: ResearchSourceEvent) => void) | undefined;
    },
    signal?: AbortSignal,
  ): Promise<ResearchRunSummary>;
}

export function createResearchHarness(
  ctx: PluginContext,
  deps: ResearchHarnessDeps,
): ResearchHarnessInstance {
  let maxHits = 6;
  let maxFetches = 3;
  let activated = false;

  return {
    activate(context: PluginContext) {
      const cfg = context.config as ResearchHarnessConfig;
      maxHits = positiveInt(cfg.maxHits, 6);
      maxFetches = positiveInt(cfg.maxFetches, 3);
      activated = true;
      context.events.emit("research-harness.activated", { maxHits, maxFetches });
    },

    async deactivate() {
      activated = false;
    },

    async run(
      task: {
        ownerId: string;
        question: string;
        onSource?: ((source: ResearchSourceEvent) => void) | undefined;
      },
      signal?: AbortSignal,
    ): Promise<ResearchRunSummary> {
      if (!activated) throw new Error("research harness is not activated");
      throwIfAborted(signal);
      const onSource = task.onSource;
      const query = SearchQuery.parse({ text: task.question, ownerId: task.ownerId });
      const limits = SearchLimits.parse({ maxHits });

      const summary: ResearchRunSummary = {
        ownerId: task.ownerId,
        question: task.question,
        hits: 0,
        denied: 0,
        fetches: 0,
        fetchErrors: 0,
        skippedBudget: 0,
        documentsStored: 0,
        documentsReused: 0,
        passagesStored: 0,
        budgetReservationId: undefined,
      };

      // budgets are reserved atomically BEFORE any external call (AGENTS.md);
      // search mode makes zero model calls, so token ceilings are nominal.
      // ANS-07: the run gets its own request row; stored documents link to
      // it so the answer path can report an honest evidence basis.
      const requestId = await deps.repositories.requests.create(
        task.ownerId,
        "search",
        task.question,
      );
      summary.requestId = requestId;
      let fetchBudget = maxFetches;
      try {
        if (deps.budget !== undefined) {
          // BUD-06: reserve only the fetch quota that remains today (up to
          // maxFetches); the returned reservation bounds the fetch loop.
          const { id, reservation } = await deps.budget.reserve({
            ownerId: task.ownerId,
            requestId,
            request: {
              maxInputTokens: 1,
              maxOutputTokens: 1,
              maxSearchCalls: 1,
              maxFetches: maxFetches,
              deadlineMs: 30_000,
            },
            estimatedInputTokens: 0,
            nowMs: Date.now(),
            clampFetchesToRemaining: true,
          });
          summary.budgetReservationId = id;
          fetchBudget = reservation.fetches;
        }

        try {
          let hits;
          const searchProvider = deps.search as SearchProvider & {
            searchWithHealth?: (
              query: SearchQuery,
              limits: SearchLimits,
              signal?: AbortSignal,
            ) => Promise<{
              hits: SearchHit[];
              health: Array<{ provider: string; ok: boolean; error?: string | undefined }>;
            }>;
            lastHealth?: () => Array<{ provider: string; ok: boolean; error?: string | undefined }>;
          };
          if (typeof searchProvider.searchWithHealth === "function") {
            const outcome = await searchProvider.searchWithHealth(query, limits, signal);
            hits = outcome.hits;
            summary.providerHealth = outcome.health;
          } else {
            hits = await deps.search.search(query, limits, signal);
            if (typeof searchProvider.lastHealth === "function") {
              summary.providerHealth = searchProvider.lastHealth();
            }
          }
          summary.hits = hits.length;
          throwIfAborted(signal);

          for (const hit of hits) {
            throwIfAborted(signal);
            if (summary.fetches >= fetchBudget) {
              summary.skippedBudget++;
              continue;
            }
            let host: string;
            try {
              host = hostOf(hit.url);
            } catch {
              summary.fetchErrors++;
              continue;
            }
            if (isSiteDenied(host)) {
              summary.denied++;
              continue; // never fetched
            }
            // SRC-25 cross-run store-level dedup: a URL the owner already
            // has stored is REUSED, not re-fetched or re-stored — no new
            // document/passage rows, no external fetch, no re-embedding.
            // The receipt still emits, with the STORED passage count and
            // relevance score. Freshness boundary (recorded): reuse is by
            // URL regardless of age; answers stay honest because the
            // exact-answer cache keys on stored content hashes. A TTL is
            // future work.
            const existing = await deps.repositories.documents.findByUrl(task.ownerId, hit.url);
            if (existing !== undefined) {
              summary.documentsReused++;
              const existingPassages = await deps.repositories.passages.countByDocument(
                task.ownerId,
                existing.id,
              );
              onSource?.({
                url: hit.url,
                title: existing.title ?? hit.title ?? undefined,
                passageCount: existingPassages,
                requestId,
                ...(existing.relevanceScore === undefined
                  ? {}
                  : { relevanceScore: existing.relevanceScore }),
              });
              continue;
            }
            // Count the attempt before the external call so failed fetches
            // consume maxFetches and the daily ledger, not just stored pages.
            summary.fetches++;
            try {
              const page = await deps.fetchPage(hit.url, signal);
              throwIfAborted(signal);
              // SRC-11 (store-with-flag): per-source evidence relevance —
              // cosine(question, FULL plain-text extract) computed ONCE per
              // source, BEFORE passage chunking. The extract is passed WHOLE
              // and UNCHUNKED (accepted-lead semantics): fastembed silently
              // truncates to ~512 tokens, so this is LEAD-WINDOW similarity
              // by design (see plans/003-004-src-ans.md SRC-11). Advisory
              // only: an embedding failure never blocks the store — the
              // document stores with an undefined score (mirror of the
              // RET-03 embed-on-store failure pattern: emit, continue).
              let relevanceScore: number | undefined;
              if (deps.embedder !== undefined) {
                try {
                  const questionVector = await deps.embedder.embedQuery(task.question);
                  const extractVector = (await deps.embedder.embedPassages([page.text]))[0];
                  if (questionVector !== undefined && extractVector !== undefined) {
                    relevanceScore = cosineSimilarity(questionVector, extractVector);
                  }
                } catch (error) {
                  ctx.events.emit("research.relevance-failed", {
                    ownerId: task.ownerId,
                    requestId,
                    tenantId: deps.repositories.tenantId,
                    message: error instanceof Error ? error.message : String(error),
                  });
                }
              }
              // exactOptionalPropertyTypes: build the literal first, assign
              // conditionally (recurring class RET-04/RET-06/RET-07).
              const docInit: DocumentInput = {
                ownerId: task.ownerId,
                canonicalUrl: hit.url, // canonicalization is later work (SRC-03+)
                originalUrl: hit.url,
                contentHash: createHash("sha256").update(page.text, "utf8").digest("hex"),
                fetchedAt: new Date().toISOString(),
                publishedAt: hit.publishedAt?.at,
                publishedOrigin: hit.publishedAt?.origin,
                title: hit.title,
                rawMime: page.contentType,
                rawText: page.text,
                requestId,
              };
              if (relevanceScore !== undefined) docInit.relevanceScore = relevanceScore;
              const docId = await deps.repositories.documents.insert(docInit);
              summary.documentsStored++;
              const extracted = deps.extract
                ? deps.extract(page.text)
                : extractPassages(page.text).map((text) => ({ text, status: "ok" as const }));
              for (const passage of extracted) {
                // SRC-12 (store-with-flag): per-chunk noise class computed
                // at store time — pure text heuristic, no failure path,
                // receipts kept; exclusion is read-time (answer pool).
                const noiseClass = classifyNoise(passage.text);
                const passageInit: PassageInput = {
                  ownerId: task.ownerId,
                  documentId: docId,
                  excerpt: passage.text,
                  extractionStatus: passage.status,
                };
                if (noiseClass !== undefined) passageInit.noiseClass = noiseClass;
                await deps.repositories.passages.insert(passageInit);
                summary.passagesStored++;
              }
              throwIfAborted(signal);
              onSource?.({
                url: hit.url,
                title: hit.title ?? undefined,
                passageCount: extracted.length,
                requestId,
                ...(relevanceScore === undefined ? {} : { relevanceScore }),
              });
            } catch (error) {
              if (isAbortError(error, signal)) throw error;
              summary.fetchErrors++;
            }
          }
        } finally {
          if (deps.budget !== undefined && summary.budgetReservationId !== undefined) {
            await deps.budget.settle({
              ownerId: task.ownerId,
              reservationId: summary.budgetReservationId,
              actual: { inputTokens: 0, outputTokens: 0, searchCalls: 1, fetches: summary.fetches },
              nowMs: Date.now(),
            });
          }
        }

        // Index what we stored for hybrid retrieval (RET-03). Local ONNX
        // inference: no external calls, no ledger activity. Failure degrades
        // honestly — the passages remain bm25-retrievable.
        if (deps.embedder !== undefined) {
          try {
            const backfill = await backfillPassageEmbeddings(
              deps.repositories.db,
              task.ownerId,
              deps.embedder,
              {
                tenantId: deps.repositories.tenantId,
                ...(signal !== undefined ? { signal } : {}),
              },
            );
            if (backfill.failureClass !== undefined) {
              ctx.events.emit("research.embeddings-failed", {
                ownerId: task.ownerId,
                requestId,
                tenantId: deps.repositories.tenantId,
                message: `embedding backfill stopped with ${backfill.failureClass}`,
              });
            } else {
              summary.embedded = backfill.passagesCompleted;
            }
          } catch (error) {
            ctx.events.emit("research.embeddings-failed", {
              ownerId: task.ownerId,
              requestId,
              tenantId: deps.repositories.tenantId,
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }

        // Legacy noise-class backfill (SRC-13): converge a pre-SRC-12
        // store at run time, owner-scoped and idempotent (the pure
        // classifier is injected). Advisory like the embeddings backfill:
        // emit and continue — never a run failure.
        try {
          summary.noiseBackfilled = await backfillPassageNoiseClasses(
            deps.repositories.db,
            task.ownerId,
            classifyNoise,
            deps.repositories.tenantId,
          );
        } catch (error) {
          ctx.events.emit("research.noise-backfill-failed", {
            ownerId: task.ownerId,
            requestId,
            tenantId: deps.repositories.tenantId,
            message: error instanceof Error ? error.message : String(error),
          });
        }

        ctx.events.emit("research.completed", {
          ownerId: summary.ownerId,
          requestId: summary.requestId,
          hits: summary.hits,
          documentsStored: summary.documentsStored,
          passagesStored: summary.passagesStored,
        });
        await deps.repositories.requests.complete(task.ownerId, requestId);
        return summary;
      } catch (error) {
        // ANS-07: a failed run fails its request row — no phantom
        // "completed" run the answer basis could ever trust.
        await deps.repositories.requests.fail(task.ownerId, requestId).catch(() => {});
        throw error;
      }
    },
  };
}
