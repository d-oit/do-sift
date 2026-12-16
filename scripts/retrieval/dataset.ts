/**
 * Retrieval evaluation dataset contract (issue #287).
 *
 * Stable query IDs, explicit required cases, paraphrase grouping, and a
 * canonical content digest make a baseline comparison meaningful. The digest
 * covers corpus text, questions, judgments, k, required/group policy; record
 * order is normalized so reordering equivalent records keeps the same
 * identity. Schema version, dataset revision, and content digest stay
 * separate fields.
 */
import { createHash } from "node:crypto";

export const RETRIEVAL_DATASET_SCHEMA_VERSION = 2;
export const RETRIEVAL_EVAL_VERSION = 1;
export const METRIC_DEFINITION_ID = "retrieval-v1:recall@k+reciprocal-rank+hit";

export type RetrievalPath = "bm25" | "hybrid";

export interface RetrievalCorpusEntry {
  id: string;
  text: string;
}

export interface RetrievalQuery {
  id: string;
  name: string;
  question: string;
  relevant: string[];
  k: number;
  required: boolean;
  paraphraseOf?: string;
}

export interface RetrievalDataset {
  schemaVersion: number;
  revision: number;
  description: string;
  corpus: RetrievalCorpusEntry[];
  queries: RetrievalQuery[];
}

export interface EvaluatorIdentity {
  path: RetrievalPath;
  evaluatorVersion: number;
  ranking: string;
  metricDefinition: string;
  embeddingModelId?: string;
  rrfK?: number;
}

export interface DatasetIdentity {
  schemaVersion: number;
  revision: number;
  contentDigest: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isRecord(value)) {
    const entries = Object.entries(value).sort(([left], [right]) => compareIds(left, right));
    return Object.fromEntries(entries.map(([key, entry]) => [key, canonicalize(entry)]));
  }
  return value;
}

export function sha256Canonical(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalize(value)))
    .digest("hex");
}

/** Validate the dataset shape, stable IDs, labels, k, and paraphrase groups. */
export function validateRetrievalDataset(value: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) return ["dataset is not a JSON object"];
  if (value.schemaVersion !== RETRIEVAL_DATASET_SCHEMA_VERSION) {
    errors.push(
      `schemaVersion must be ${RETRIEVAL_DATASET_SCHEMA_VERSION} (got ${String(value.schemaVersion)})`,
    );
  }
  if (!Number.isInteger(value.revision) || (value.revision as number) < 1) {
    errors.push("revision must be a positive integer");
  }
  const corpus = value.corpus;
  const queries = value.queries;
  if (!Array.isArray(corpus) || corpus.length === 0) {
    errors.push("corpus must be a non-empty array");
  }
  if (!Array.isArray(queries) || queries.length === 0) {
    errors.push("queries must be a non-empty array");
  }
  if (!Array.isArray(corpus) || !Array.isArray(queries)) return errors;

  const corpusIds = new Set<string>();
  corpus.forEach((entry: unknown, index: number) => {
    if (!isRecord(entry)) {
      errors.push(`corpus[${index}] is not an object`);
      return;
    }
    if (!isNonEmptyString(entry.id)) {
      errors.push(`corpus[${index}].id must be a non-empty string`);
    } else if (corpusIds.has(entry.id)) {
      errors.push(`duplicate corpus id: ${entry.id}`);
    } else {
      corpusIds.add(entry.id);
    }
    if (!isNonEmptyString(entry.text)) errors.push(`corpus[${index}].text must be non-empty`);
  });

  const queryIds = new Set<string>();
  const parents = new Map<string, string | undefined>();
  queries.forEach((entry: unknown, index: number) => {
    if (!isRecord(entry)) {
      errors.push(`queries[${index}] is not an object`);
      return;
    }
    if (!isNonEmptyString(entry.id)) {
      errors.push(`queries[${index}].id must be a non-empty string`);
    } else if (queryIds.has(entry.id)) {
      errors.push(`duplicate query id: ${entry.id}`);
    } else {
      queryIds.add(entry.id);
      parents.set(entry.id, isNonEmptyString(entry.paraphraseOf) ? entry.paraphraseOf : undefined);
    }
    if (!isNonEmptyString(entry.name)) errors.push(`queries[${index}].name must be non-empty`);
    if (!isNonEmptyString(entry.question)) {
      errors.push(`queries[${index}].question must be non-empty`);
    }
    if (!Number.isInteger(entry.k) || (entry.k as number) < 1) {
      errors.push(`queries[${index}].k must be a positive integer`);
    }
    if (typeof entry.required !== "boolean") {
      errors.push(`queries[${index}].required must be a boolean`);
    }
    if (!Array.isArray(entry.relevant) || entry.relevant.length === 0) {
      errors.push(`queries[${index}].relevant must be a non-empty array`);
      return;
    }
    const relevantIds = new Set<string>();
    for (const id of entry.relevant) {
      if (!isNonEmptyString(id)) {
        errors.push(`queries[${index}].relevant contains a non-string id`);
      } else if (relevantIds.has(id)) {
        errors.push(`queries[${index}].relevant repeats corpus id ${id}`);
      } else if (!corpusIds.has(id)) {
        errors.push(`queries[${index}].relevant references unknown corpus id ${id}`);
      }
      if (isNonEmptyString(id)) relevantIds.add(id);
    }
    if (entry.paraphraseOf !== undefined && !isNonEmptyString(entry.paraphraseOf)) {
      errors.push(`queries[${index}].paraphraseOf must be a non-empty string when present`);
    }
  });

  for (const [id, parent] of parents) {
    if (parent === undefined) continue;
    if (parent === id) {
      errors.push(`query ${id} cannot paraphrase itself`);
    } else if (!queryIds.has(parent)) {
      errors.push(`query ${id} paraphrases unknown query ${parent}`);
    } else if (parents.get(parent) !== undefined) {
      errors.push(`query ${id} paraphrases ${parent}, which is itself a paraphrase`);
    }
  }
  return errors;
}

/** SHA-256 over canonical corpus content, questions, judgments, k, and policy. */
export function datasetContentDigest(dataset: RetrievalDataset): string {
  const content = {
    corpus: [...dataset.corpus]
      .sort((a, b) => compareIds(a.id, b.id))
      .map((entry) => ({ id: entry.id, text: entry.text })),
    queries: [...dataset.queries]
      .sort((a, b) => compareIds(a.id, b.id))
      .map((query) => ({
        id: query.id,
        question: query.question,
        relevant: [...query.relevant].sort(compareIds),
        k: query.k,
        required: query.required,
        paraphraseOf: query.paraphraseOf ?? null,
      })),
  };
  return sha256Canonical(content);
}

export function datasetIdentity(dataset: RetrievalDataset): DatasetIdentity {
  return {
    schemaVersion: dataset.schemaVersion,
    revision: dataset.revision,
    contentDigest: datasetContentDigest(dataset),
  };
}

export function bm25EvaluatorIdentity(): EvaluatorIdentity {
  return {
    path: "bm25",
    evaluatorVersion: RETRIEVAL_EVAL_VERSION,
    ranking: "fts5-bm25",
    metricDefinition: METRIC_DEFINITION_ID,
  };
}

export function hybridEvaluatorIdentity(embeddingModelId: string, rrfK: number): EvaluatorIdentity {
  return {
    path: "hybrid",
    evaluatorVersion: RETRIEVAL_EVAL_VERSION,
    ranking: "rrf",
    metricDefinition: METRIC_DEFINITION_ID,
    embeddingModelId,
    rrfK,
  };
}

export function evaluatorDigest(identity: EvaluatorIdentity): string {
  return sha256Canonical(identity);
}
