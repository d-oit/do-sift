import type { IsoErrorKind } from "./protocol.js";

/**
 * Typed failure raised by the isolated host (plan 125, R-04). `kind` says who
 * refused and why: `capability`/`guardrail` are the parent broker's decisions,
 * `timeout`/`limit` are the supervisor's caps, `crashed` means the child died,
 * `protocol`/`import`/`plugin` are the child's own reports, `import` covers a
 * module the child could not load.
 */
export class IsolationError extends Error {
  readonly kind: IsoErrorKind;
  constructor(kind: IsoErrorKind, message: string) {
    super(message);
    this.name = "IsolationError";
    this.kind = kind;
  }
}

export function toIsolationError(
  error: unknown,
  fallbackKind: IsoErrorKind = "plugin",
): IsolationError {
  if (error instanceof IsolationError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new IsolationError(fallbackKind, message);
}
