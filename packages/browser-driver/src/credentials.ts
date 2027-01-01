/**
 * Shared DOM-level credential refusal for browser drivers (BRW-03, ADR 0005).
 *
 * The browser harness refuses credential-shaped selectors before it calls a
 * driver. Drivers repeat the check against the real element so an innocent
 * selector cannot hide a password or payment field.
 */
import { isCredentialSelector } from "@do-sift/plugin-harness-browser";

export class CredentialTypingError extends Error {
  constructor(
    public readonly selector: string,
    reason: string,
  ) {
    super(`refusing to type into "${selector}": ${reason}`);
    this.name = "CredentialTypingError";
  }
}

export interface ElementInfo {
  tag: string;
  type?: string | null | undefined;
  autocomplete?: string | null | undefined;
  label: string;
}

const CREDENTIAL_AUTOCOMPLETE = [
  "current-password",
  "new-password",
  "one-time-code",
  "cc-number",
  "cc-csc",
  "cc-exp",
];

export function credentialRefusalReason(info: ElementInfo, selector: string): string | undefined {
  if (info.tag.toLowerCase() === "input" && String(info.type ?? "").toLowerCase() === "password") {
    return "element is input[type=password]";
  }
  if (
    info.autocomplete !== undefined &&
    info.autocomplete !== null &&
    info.autocomplete !== "" &&
    info.autocomplete.toLowerCase() !== "off"
  ) {
    const autocomplete = info.autocomplete.toLowerCase();
    if (CREDENTIAL_AUTOCOMPLETE.some((pattern) => autocomplete.includes(pattern))) {
      return `autocomplete="${info.autocomplete}" marks a credential field`;
    }
  }
  if (isCredentialSelector(info.label)) {
    return `element name/label "${info.label}" is credential-shaped`;
  }
  if (isCredentialSelector(selector)) {
    return "selector is credential-shaped";
  }
  return undefined;
}
