/**
 * Offline research-run diff (issue #271, plan 101).
 *
 * Groups two stored search runs by canonical URL and the sets of DISTINCT
 * stored content hashes per URL. Pure and deterministic: the caller supplies
 * rows it is already authorized to read (owner+tenant scoped), the output is
 * URL-sorted, and nothing here fetches, calls a model, or writes storage.
 *
 * Honesty rules:
 * - a source missing from the second run is `absent-from-second-run`, never
 *   "deleted" — storage pruning or an incomplete run looks identical;
 * - a URL whose hashes are missing on either side, or that carries multiple
 *   distinct versions within one run, is `unknown` — never guessed.
 */
export const RESEARCH_DIFF_SCHEMA_VERSION = 1;

export interface ResearchDiffRunInput {
  request: {
    id: string;
    status: string;
    createdAt: string;
    completedAt?: string | null;
  };
  documents: ReadonlyArray<{
    id: string;
    canonicalUrl: string;
    contentHash?: string | null;
  }>;
}

export interface ResearchDiffDocRef {
  documentId: string;
  /** Stored content hash, or null when the row has none. */
  contentHash: string | null;
}

export interface ResearchDiffEntry {
  url: string;
  from: ResearchDiffDocRef[];
  to: ResearchDiffDocRef[];
}

export interface ResearchDiffRunSummary {
  requestId: string;
  status: string;
  createdAt: string;
  completedAt: string | null;
  /** False when the run did not complete — empty groups cannot imply deletion. */
  complete: boolean;
}

export interface ResearchDiffResult {
  schemaVersion: number;
  from: ResearchDiffRunSummary;
  to: ResearchDiffRunSummary;
  counts: {
    added: number;
    absentFromSecondRun: number;
    changed: number;
    unchanged: number;
    unknown: number;
  };
  added: ResearchDiffEntry[];
  absentFromSecondRun: ResearchDiffEntry[];
  changed: ResearchDiffEntry[];
  unchanged: ResearchDiffEntry[];
  unknown: ResearchDiffEntry[];
}

export class ResearchDiffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResearchDiffError";
  }
}

/** A run is comparable only when it finished; failed/pending runs are flagged. */
function runSummary(run: ResearchDiffRunInput): ResearchDiffRunSummary {
  if (run.request.id.trim() === "") throw new ResearchDiffError("run request id is empty");
  return {
    requestId: run.request.id,
    status: run.request.status,
    createdAt: run.request.createdAt,
    completedAt: run.request.completedAt ?? null,
    complete: run.request.status === "completed",
  };
}

function refsFor(run: ResearchDiffRunInput, url: string): ResearchDiffDocRef[] {
  return run.documents
    .filter((d) => d.canonicalUrl === url)
    .map((d) => ({
      documentId: d.id,
      contentHash: d.contentHash === null || d.contentHash === undefined ? null : d.contentHash,
    }))
    .sort((a, b) => a.documentId.localeCompare(b.documentId));
}

/** Distinct non-null hashes for one URL in one run; empty when none stored. */
function distinctHashes(run: ResearchDiffRunInput, url: string): Set<string> {
  const out = new Set<string>();
  for (const d of run.documents) {
    if (d.canonicalUrl === url && d.contentHash !== null && d.contentHash !== undefined) {
      out.add(d.contentHash);
    }
  }
  return out;
}

function sameHashes(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const h of a) if (!b.has(h)) return false;
  return true;
}

function entry(
  url: string,
  from: ResearchDiffDocRef[],
  to: ResearchDiffDocRef[],
): ResearchDiffEntry {
  return { url, from, to };
}

/**
 * Group two runs. Deterministic: every group is sorted by URL, doc refs by
 * document id, and identical inputs always produce identical JSON.
 */
export function diffResearchRuns(
  from: ResearchDiffRunInput,
  to: ResearchDiffRunInput,
): ResearchDiffResult {
  const urls = new Set<string>();
  for (const d of from.documents) urls.add(d.canonicalUrl);
  for (const d of to.documents) urls.add(d.canonicalUrl);
  const sorted = [...urls].sort((a, b) => a.localeCompare(b));

  const added: ResearchDiffEntry[] = [];
  const absentFromSecondRun: ResearchDiffEntry[] = [];
  const changed: ResearchDiffEntry[] = [];
  const unchanged: ResearchDiffEntry[] = [];
  const unknown: ResearchDiffEntry[] = [];

  for (const url of sorted) {
    const inFrom = from.documents.some((d) => d.canonicalUrl === url);
    const inTo = to.documents.some((d) => d.canonicalUrl === url);
    if (inFrom && !inTo) {
      absentFromSecondRun.push(entry(url, refsFor(from, url), []));
      continue;
    }
    if (!inFrom && inTo) {
      added.push(entry(url, [], refsFor(to, url)));
      continue;
    }
    // present in both: classify by distinct stored hash sets, no guessing
    const fromHashes = distinctHashes(from, url);
    const toHashes = distinctHashes(to, url);
    const ambiguous = fromHashes.size > 1 || toHashes.size > 1;
    if (ambiguous || fromHashes.size === 0 || toHashes.size === 0) {
      unknown.push(entry(url, refsFor(from, url), refsFor(to, url)));
    } else if (sameHashes(fromHashes, toHashes)) {
      unchanged.push(entry(url, refsFor(from, url), refsFor(to, url)));
    } else {
      changed.push(entry(url, refsFor(from, url), refsFor(to, url)));
    }
  }

  return {
    schemaVersion: RESEARCH_DIFF_SCHEMA_VERSION,
    from: runSummary(from),
    to: runSummary(to),
    counts: {
      added: added.length,
      absentFromSecondRun: absentFromSecondRun.length,
      changed: changed.length,
      unchanged: unchanged.length,
      unknown: unknown.length,
    },
    added,
    absentFromSecondRun,
    changed,
    unchanged,
    unknown,
  };
}
