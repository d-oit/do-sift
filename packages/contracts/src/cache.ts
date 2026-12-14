import { z } from "zod";
import { OwnerId } from "./common.js";

/**
 * Deterministic cache-key inputs. Exact-answer caching only (D5/Plan 004):
 * the key must preserve negation, quantities, versions, and temporal
 * meaning; a different owner never shares a cache entry.
 */
export const CacheKeyInput = z.object({
  ownerId: OwnerId,
  question: z.string().min(1).max(512),
  mode: z.enum(["search", "answer"]),
  language: z.string().min(2).max(8).default("en"),
  sourceVersions: z.array(z.string().min(8).max(128)).default([]),
  /**
   * Ordered packed-evidence fingerprints (issue #266): one
   * `${contentHash}:${passageId}` per packed passage, in pack order. Unlike
   * `sourceVersions` these are NOT sorted — packing order is part of the
   * effective evidence — and passage identity survives dedup, so growing or
   * reordering the pack over one document still invalidates.
   */
  evidenceFingerprints: z.array(z.string().min(1).max(200)).default([]),
  /**
   * Synthesis output cap (issue #266): it feeds packing and the answer
   * envelope, so two runs differing only in the cap are different answers.
   */
  outputCap: z.number().int().positive().max(1_000_000).default(700),
  policyRevision: z.string().min(1),
  promptRevision: z.string().min(1),
  modelRevision: z.string().min(1),
});
export type CacheKeyInput = z.infer<typeof CacheKeyInput>;
/** What callers may pass: defaults for fingerprints/outputCap are applied by parse. */
export type CacheKeyParams = z.input<typeof CacheKeyInput>;

/**
 * Normalize a question for exact-cache lookups: collapse whitespace, trim,
 * NFC-normalize, lowercase. Deliberately conservative — we never stem or
 * drop words, because "does not support" must never hit "does support".
 */
export function normalizeQuestion(question: string): string {
  return question.normalize("NFC").replace(/\s+/gu, " ").trim().toLowerCase();
}

/** FNV-1a 64-bit as hex — stable across processes, no dependencies. */
function fnv1a64(input: string): string {
  // BigInt FNV-1a with prime 0x100000001b3, offset 0xcbf29ce484222325.
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (const byte of Buffer.from(input, "utf8")) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
}

export function buildCacheKey(input: CacheKeyParams): string {
  // parse applies the fingerprint/outputCap defaults and validates bounds
  const key = CacheKeyInput.parse(input);
  const canonical = JSON.stringify({
    o: key.ownerId,
    q: normalizeQuestion(key.question),
    m: key.mode,
    l: key.language,
    s: [...key.sourceVersions].sort(),
    // fingerprints stay in pack order: reordering the pack is a new answer
    e: key.evidenceFingerprints,
    oc: key.outputCap,
    p: key.policyRevision,
    pr: key.promptRevision,
    mr: key.modelRevision,
  });
  // v2 (issue #266): v1 digested only sorted sourceVersions and a static
  // model revision, so model swaps and same-document pack changes hit. The
  // prefix bump makes every v1 entry miss safely; no data migration.
  return `ans:v2:${fnv1a64(canonical)}`;
}
