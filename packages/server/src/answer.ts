/** Answer service. Contracts live in answer-contracts.ts, pure helpers in answer-evidence.ts. */
import {
  buildCacheKey,
  CitationError,
  normalizeQuestion,
  validateCitations,
  type Answer,
  type DraftAnswer,
  type SynthesisRequest,
} from "@do-sift/contracts";
import {
  BudgetServiceError,
  hybridSearch,
  searchPassages,
  type PassageHit,
} from "@do-sift/storage";
import { AnswerCancelledError, DEFAULTS } from "./answer-contracts.js";
import type {
  AnswerOutcome,
  AnswerServiceDeps,
  AnswerServiceOptions,
  AnswerTask,
  DegradationReason,
  SynthesisAuditEvent,
  UsageReconciliation,
} from "./answer-contracts.js";
import {
  detectSuspects,
  evidenceOnlyAnswer,
  markUnresolvedClaims,
  packPassages,
} from "./answer-evidence.js";
export type { AnswerRevisions } from "./answer-contracts.js";
export type { AnswerServiceOptions } from "./answer-contracts.js";
export type { AnswerServiceDeps } from "./answer-contracts.js";
export type { SynthesisAuditEvent } from "./answer-contracts.js";
export type { AnswerTask } from "./answer-contracts.js";
export type { UsageReconciliation } from "./answer-contracts.js";
export type { SuspectReceipt } from "./answer-contracts.js";
export type { AnswerOutcome } from "./answer-contracts.js";
export { DEFAULT_RELEVANCE_FLOOR } from "./answer-contracts.js";
export { AnswerCancelledError } from "./answer-contracts.js";
export function createAnswerService(deps: AnswerServiceDeps, options: AnswerServiceOptions = {}) {
  const maxInputTokens = options.maxInputTokens ?? DEFAULTS.maxInputTokens;
  const maxOutputTokens = options.maxOutputTokens ?? DEFAULTS.maxOutputTokens;
  const maxPassages = options.maxPassages ?? DEFAULTS.maxPassages;
  const relevanceFloor = options.relevanceFloor ?? DEFAULTS.relevanceFloor;
  const noiseFilter = options.noiseFilter ?? DEFAULTS.noiseFilter;
  const revisions = {
    // p4: SRC-21 — the classifier also flags bracketed-citation entries,
    // code-comment shards, and lowercase-start shards, so the packed
    // passage set can change under an identical sourceVersions set (D5
    // conservatism). (p3: SRC-18 — fragment chunks; p2: SRC-12 —
    // noise-classified passages excluded from packing; p1: ANS-08 —
    // retrieval became question-scoped.)
    policyRevision: options.revisions?.policyRevision ?? "p4",
    // pr4: plan 072 — the live-model system prompt invites the producer
    // to flag cited-passage disagreement via conflicting, so pre-pr4
    // cache rows predate the conflict-flag contract; the bump (D5)
    // invalidates them. (pr3: plan 070 quote; pr2: ANS-11 neutralized
    // JSON records; pr1: ANS-02 packing semantics.)
    promptRevision: options.revisions?.promptRevision ?? "pr4",
    // issue #266: the key must distinguish model paths, so the default
    // derives from the composed model identity instead of a static "m0";
    // an explicit override (deployment revision) still wins.
    modelRevision: options.revisions?.modelRevision ?? `${deps.model.name}/${deps.model.modelId}`,
  };

  /** Cache key from the exact-answer inputs (D5, issue #266): source versions
   * are the retrieved documents' content hashes, evidence fingerprints keep
   * packed passage identity in pack order, and the output cap joins because
   * it shapes packing — new evidence or a new model = new answer. */
  function cacheKeyFor(
    ownerId: string,
    question: string,
    sourceVersions: string[],
    evidenceFingerprints: string[],
  ): string {
    return buildCacheKey({
      ownerId,
      question,
      mode: "answer",
      language: "en",
      sourceVersions,
      evidenceFingerprints,
      outputCap: maxOutputTokens,
      policyRevision: revisions.policyRevision,
      promptRevision: revisions.promptRevision,
      modelRevision: revisions.modelRevision,
    });
  }

  /** ANS-07 evidence basis over the retrieved passages: does ANY of them
   * belong to a completed research run for this owner+question? Legacy
   * (unlinked) documents are never counted as from-run. */
  async function evidenceBasis(
    ownerId: string,
    question: string,
    documentIds: string[],
  ): Promise<"run" | "legacy" | "cross-question"> {
    const links = await deps.repositories.documents.linkByDocumentId(ownerId, documentIds);
    const wanted = new Set(
      (await deps.repositories.requests.completedSearches(ownerId))
        .filter((r) => normalizeQuestion(r.question) === normalizeQuestion(question))
        .map((r) => r.id),
    );
    const bases = documentIds.map((id) => links[id] ?? null);
    if (bases.some((reqId) => reqId !== null && wanted.has(reqId))) return "run";
    if (bases.some((reqId) => reqId === null)) return "legacy";
    return "cross-question";
  }

  return {
    async answer(task: AnswerTask, signal?: AbortSignal): Promise<AnswerOutcome> {
      if (signal?.aborted) throw new AnswerCancelledError();

      // ANS-08: scope candidates to this question's completed runs when
      // any exist; otherwise fall back to the whole owner corpus.
      const ownRunIds = (await deps.repositories.requests.completedSearches(task.ownerId))
        .filter((r) => normalizeQuestion(r.question) === normalizeQuestion(task.question))
        .map((r) => r.id);
      let scopedDocIds: string[] | undefined;
      if (ownRunIds.length > 0) {
        const scoped = await deps.repositories.documents.idsByRequestIds(task.ownerId, ownRunIds);
        if (scoped.length > 0) scopedDocIds = scoped;
      }

      let retrieved: PassageHit[] =
        scopedDocIds !== undefined
          ? deps.embedder === undefined
            ? await searchPassages(
                deps.client,
                task.ownerId,
                task.question,
                maxPassages,
                scopedDocIds,
                relevanceFloor,
                noiseFilter,
                deps.repositories.tenantId,
              )
            : await hybridSearch(
                deps.client,
                task.ownerId,
                task.question,
                maxPassages,
                deps.embedder,
                scopedDocIds,
                relevanceFloor,
                noiseFilter,
                deps.repositories.tenantId,
              )
          : deps.embedder === undefined
            ? await searchPassages(
                deps.client,
                task.ownerId,
                task.question,
                maxPassages,
                undefined,
                relevanceFloor,
                noiseFilter,
                deps.repositories.tenantId,
              )
            : await hybridSearch(
                deps.client,
                task.ownerId,
                task.question,
                maxPassages,
                deps.embedder,
                undefined,
                relevanceFloor,
                noiseFilter,
                deps.repositories.tenantId,
              );

      if (scopedDocIds !== undefined && retrieved.length === 0) {
        // the floor emptied the scoped pool: re-include own-run docs without the floor
        // (SRC-12 note: the noise filter STAYS on — the fallback exists for the
        // floor's false negatives on on-topic evidence, not for noise)
        retrieved =
          deps.embedder === undefined
            ? await searchPassages(
                deps.client,
                task.ownerId,
                task.question,
                maxPassages,
                scopedDocIds,
                undefined,
                noiseFilter,
                deps.repositories.tenantId,
              )
            : await hybridSearch(
                deps.client,
                task.ownerId,
                task.question,
                maxPassages,
                deps.embedder,
                scopedDocIds,
                undefined,
                noiseFilter,
                deps.repositories.tenantId,
              );
      }

      const sourceVersions = [...new Set(retrieved.map((p) => p.contentHash))].sort();
      // issue #266: pack identity in pack order — `${contentHash}:${passageId}`
      // survives dedup of same-document hashes and reordering of the pack.
      const evidenceFingerprints = retrieved.map((p) => `${p.contentHash}:${p.passageId}`);
      const cacheKey = cacheKeyFor(
        task.ownerId,
        task.question,
        sourceVersions,
        evidenceFingerprints,
      );
      const basis =
        retrieved.length === 0
          ? undefined
          : await evidenceBasis(
              task.ownerId,
              task.question,
              retrieved.map((p) => p.documentId),
            );

      // ---- exact-answer cache: a hit reruns nothing (D5) ----
      const cached = await deps.repositories.answers.findByCacheKey(task.ownerId, cacheKey);
      if (cached) {
        // issue #266: confirm the stored citations still resolve in scope
        // before serving the receipt; retention may have removed evidence.
        const citations = [...new Set(cached.blocks.flatMap((b) => b.citations))];
        if (citations.length > 0) {
          const existing = await deps.repositories.passages.existingIds(task.ownerId, citations);
          if (!citations.every((id) => existing.has(id))) {
            // invalid citations degrade to evidence-only output; no repair loop
            return {
              requestId: undefined,
              answerId: cached.id,
              cached: true,
              degraded: true,
              evidenceOnly: true,
              degradationReason: "citation-invalid" as const,
            };
          }
        }
        return {
          requestId: undefined,
          answerId: cached.id,
          cached: true,
          degraded: cached.evidenceOnly,
          evidenceOnly: cached.evidenceOnly,
          // Only no-evidence answers are cached while degraded; unresolved
          // and model-failure answers never get a cache key.
          ...(cached.evidenceOnly ? { degradationReason: "no-evidence" as const } : {}),
          evidenceFromRun: cached.evidenceFromRun ?? "legacy",
          usage: cached.usage,
        };
      }

      const requestId = await deps.repositories.requests.create(
        task.ownerId,
        "answer",
        task.question,
      );

      let reservationId: string | undefined;
      let actual: { inputTokens: number; outputTokens: number } | undefined;
      let reservationSettled = false;

      try {
        // no evidence → honest empty evidence-only answer, zero model calls
        if (retrieved.length === 0) {
          const answer = evidenceOnlyAnswer(task.ownerId, task.question, []);
          const answerId = await deps.repositories.answers.insert({
            ownerId: task.ownerId,
            requestId,
            blocks: answer.blocks,
            evidenceOnly: true,
            cacheKey,
          });
          await deps.repositories.requests.complete(task.ownerId, requestId);
          return {
            requestId,
            answerId,
            cached: false,
            degraded: true,
            evidenceOnly: true,
            degradationReason: "no-evidence",
            evidenceFromRun: undefined,
          };
        }

        const candidates = retrieved.map((p) => ({ id: p.passageId, text: p.excerpt }));
        const packed = packPassages(
          task.question,
          candidates,
          maxInputTokens,
          maxOutputTokens,
          deps.model,
        );
        const request: SynthesisRequest = {
          question: task.question,
          passages: packed,
          followUps: [],
          maxInputTokens,
          maxOutputTokens,
        };
        const estimatedInputTokens = deps.model.estimateInputTokens(request);
        if (packed.length === 0 || estimatedInputTokens + maxOutputTokens > maxInputTokens) {
          const receipts = candidates.slice(0, 1);
          const answer = evidenceOnlyAnswer(task.ownerId, task.question, receipts);
          const answerId = await deps.repositories.answers.insert({
            ownerId: task.ownerId,
            requestId,
            blocks: answer.blocks,
            evidenceOnly: true,
            evidenceFromRun: basis,
            promptRevision: revisions.promptRevision,
            policyRevision: revisions.policyRevision,
            modelRevision: revisions.modelRevision,
          });
          await deps.repositories.requests.complete(task.ownerId, requestId);
          return {
            requestId,
            answerId,
            cached: false,
            degraded: true,
            evidenceOnly: true,
            degradationReason: "prompt-too-large",
            evidenceFromRun: basis,
            suspectEvidence: detectSuspects(receipts),
          };
        }

        const suspect = detectSuspects(packed);
        if (deps.budget !== undefined) {
          try {
            const { id } = await deps.budget.reserve({
              ownerId: task.ownerId,
              requestId,
              request: {
                maxInputTokens,
                maxOutputTokens,
                maxSearchCalls: 0,
                maxFetches: 0,
                deadlineMs: 30_000,
              },
              estimatedInputTokens,
              nowMs: Date.now(),
            });
            reservationId = id;
          } catch (e) {
            if (!(e instanceof BudgetServiceError) || e.kind !== "cap-exceeded") throw e;
            // Daily cap reached: answer from stored evidence with zero model
            // calls. The transient refusal is never cached, so the same
            // question can use the model again after the UTC-day reset.
            const answer = evidenceOnlyAnswer(task.ownerId, task.question, packed);
            const answerId = await deps.repositories.answers.insert({
              ownerId: task.ownerId,
              requestId,
              blocks: answer.blocks,
              evidenceOnly: true,
              evidenceFromRun: basis,
              promptRevision: revisions.promptRevision,
              policyRevision: revisions.policyRevision,
              modelRevision: revisions.modelRevision,
            });
            await deps.repositories.requests.complete(task.ownerId, requestId);
            return {
              requestId,
              answerId,
              cached: false,
              degraded: true,
              evidenceOnly: true,
              degradationReason: "budget-exhausted",
              evidenceFromRun: basis,
              suspectEvidence: suspect,
            };
          }
        }

        let answer: Answer | undefined;
        let degraded = false;
        let degradedReason: DegradationReason | undefined;
        if (signal?.aborted) throw new AnswerCancelledError();
        let draft: DraftAnswer | undefined;
        let synthesisFailure: string | undefined;
        try {
          draft = await deps.model.complete(request, signal);
        } catch (e) {
          if (signal?.aborted || e instanceof AnswerCancelledError) throw e;
          // Honest fallback: the model failed, but the stored evidence can
          // still answer with receipts. No fabricated claims, no fail-closed
          // 500, no cache entry (the next question retries the model).
          degraded = true;
          degradedReason = "model-failed";
          synthesisFailure =
            typeof (e as { kind?: unknown }).kind === "string"
              ? ((e as { kind: string }).kind ?? "unknown")
              : "unknown";
          answer = evidenceOnlyAnswer(task.ownerId, task.question, packed);
        }
        if (draft !== undefined) {
          actual = { inputTokens: draft.usage.inputTokens, outputTokens: draft.usage.outputTokens };
          answer = {
            ownerId: task.ownerId,
            question: task.question,
            blocks: draft.blocks,
            usage: draft.usage,
            evidenceOnly: false,
          };
          try {
            // the model may only cite evidence it was actually given
            validateCitations(answer, new Set(packed.map((p) => p.id)));
          } catch (e) {
            if (!(e instanceof CitationError)) throw e;
            degraded = true;
            degradedReason = "citation-invalid";
            // Per-claim honesty: keep claims whose citations resolve, flag the
            // rest unresolved. When nothing survives, the whole answer still
            // degrades to self-citing stored evidence (no repair loop).
            const marked = markUnresolvedClaims(answer, new Set(packed.map((p) => p.id)));
            answer =
              marked.resolvedClaims === 0
                ? evidenceOnlyAnswer(task.ownerId, task.question, packed)
                : { ...answer, blocks: marked.blocks };
          }
        }
        if (answer === undefined) {
          // Unreachable: either the draft branch or the fallback assigned it.
          throw new Error("answer path produced no answer");
        }

        const answerId = await deps.repositories.answers.insert({
          ownerId: task.ownerId,
          requestId,
          blocks: answer.blocks,
          evidenceOnly: answer.evidenceOnly,
          cacheKey: degraded ? undefined : cacheKey,
          evidenceFromRun: basis,
          usage: answer.usage
            ? {
                inputTokens: answer.usage.inputTokens,
                outputTokens: answer.usage.outputTokens,
                model: answer.usage.model,
                estimated: answer.usage.estimated,
              }
            : undefined,
          promptRevision: revisions.promptRevision,
          policyRevision: revisions.policyRevision,
          modelRevision: revisions.modelRevision,
        });
        await deps.repositories.requests.complete(task.ownerId, requestId);

        let reconciliation: UsageReconciliation | undefined;
        if (deps.budget !== undefined && reservationId !== undefined) {
          const settled = await deps.budget.settle({
            ownerId: task.ownerId,
            reservationId,
            actual: actual ?? { inputTokens: 0, outputTokens: 0 },
            nowMs: Date.now(),
          });
          reservationSettled = true;
          reconciliation = {
            overrun: settled.overrun,
            deltaInput: settled.deltaInput,
            deltaOutput: settled.deltaOutput,
          };
        }

        // EXT-03 (issue #123): the synthesis audit record. Written after the
        // ledger settles so the token counts are the CALL's actuals, and
        // best-effort so a logging failure never loses a produced answer.
        if (deps.onSynthesis !== undefined) {
          const event: SynthesisAuditEvent = {
            tenantId: deps.repositories.tenantId,
            ownerId: task.ownerId,
            requestId,
            answerId,
            provider: deps.model.name,
            model: deps.model.modelId,
            estimated: answer.usage?.estimated ?? true,
            inputTokens: answer.usage?.inputTokens ?? 0,
            outputTokens: answer.usage?.outputTokens ?? 0,
            outcome: synthesisFailure === undefined ? "completed" : "failed",
            ...(synthesisFailure === undefined ? {} : { failureKind: synthesisFailure }),
            at: new Date().toISOString(),
          };
          try {
            await deps.onSynthesis(event);
          } catch {
            // Audit is not the answer: swallow (the answer is already stored).
          }
        }

        return {
          requestId,
          answerId,
          cached: false,
          degraded,
          evidenceOnly: answer.evidenceOnly,
          ...(degradedReason === undefined ? {} : { degradationReason: degradedReason }),
          evidenceFromRun: basis,
          usage: answer.usage,
          reconciliation,
          suspectEvidence: suspect,
        };
      } catch (e) {
        if (deps.budget !== undefined && reservationId !== undefined && !reservationSettled) {
          await deps.budget
            .settle({
              ownerId: task.ownerId,
              reservationId,
              actual: actual ?? { inputTokens: 0, outputTokens: 0 },
              nowMs: Date.now(),
            })
            .catch(() => {});
        }
        await deps.repositories.requests.fail(task.ownerId, requestId).catch(() => {});
        throw e;
      }
    },
  };
}
