export interface RetrievalEvalDatasetShape {
  corpus: readonly { id: string }[];
  queries: readonly {
    question: string;
    relevant: readonly string[];
    k: number;
  }[];
}

export function hasChecks(count: number): boolean {
  return count > 0;
}

export function hasNonEmptyRetrievalDataset(dataset: RetrievalEvalDatasetShape): boolean {
  return dataset.corpus.length > 0 && dataset.queries.length > 0;
}

export function hasUniqueCorpusIds(corpus: RetrievalEvalDatasetShape["corpus"]): boolean {
  return new Set(corpus.map((passage) => passage.id)).size === corpus.length;
}

export function hasValidRetrievalLabels(
  queries: RetrievalEvalDatasetShape["queries"],
  corpusIds: ReadonlySet<string>,
): boolean {
  return queries.every(
    (query) =>
      query.relevant.every((id) => corpusIds.has(id)) &&
      query.k > 0 &&
      query.question.trim().length > 0 &&
      query.relevant.length > 0,
  );
}
