export interface ParsedTimestamp {
  /** Canonical UTC instant, with millisecond precision. */
  iso: string;
  /** Epoch milliseconds used for instant comparisons. */
  epochMs: number;
  /** Canonical UTC second without a fractional component. */
  wholeSecondIso: string;
}

export type DateOnlyEdge = "start" | "end";

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
// Two shapes instead of one optional fraction group: a quantified group
// inside an optional group trips bounded-backtracking safety analysis
// (Codacy detect-unsafe-regex) even though this pattern is linear. Named
// groups keep presence checks meaningful under every typechecker.
const DATE_TIME_FRACTION =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})[Tt](?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})\.(?<fraction>\d{1,3})(?<zone>[Zz]|[+-]\d{2}:\d{2})$/;
const DATE_TIME_WHOLE =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})[Tt](?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})(?<zone>[Zz]|[+-]\d{2}:\d{2})$/;

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

function validDate(year: number, month: number, day: number): boolean {
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

function parsedInstant(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  millisecond: number,
  offsetMinutes: number,
): ParsedTimestamp {
  const instant = new Date(0);
  instant.setUTCFullYear(year, month - 1, day);
  instant.setUTCHours(hour, minute, second, millisecond);
  const epochMs = instant.getTime() - offsetMinutes * 60_000;
  instant.setTime(epochMs);
  const utcYear = instant.getUTCFullYear();
  if (!Number.isFinite(epochMs) || utcYear < 0 || utcYear > 9999) {
    throw new RangeError("timestamp is outside the supported UTC year range");
  }
  const iso = instant.toISOString();
  return {
    iso,
    epochMs,
    wholeSecondIso: `${iso.slice(0, 19)}Z`,
  };
}

/**
 * Parse a date-only value as a UTC day edge or a zone-qualified ISO date-time.
 * Date-times without an explicit zone are rejected rather than interpreted in
 * the host's local timezone. Fractions are limited to JavaScript millisecond
 * precision; seconds must be 00–59 (leap seconds are not representable here).
 */
export function parseIsoTimestamp(
  value: string,
  dateOnlyEdge: DateOnlyEdge = "start",
): ParsedTimestamp {
  const dateMatch = DATE_ONLY.exec(value);
  if (dateMatch !== null) {
    const year = Number(dateMatch[1]);
    const month = Number(dateMatch[2]);
    const day = Number(dateMatch[3]);
    if (!validDate(year, month, day)) throw new RangeError("invalid calendar date");
    return parsedInstant(
      year,
      month,
      day,
      dateOnlyEdge === "end" ? 23 : 0,
      dateOnlyEdge === "end" ? 59 : 0,
      dateOnlyEdge === "end" ? 59 : 0,
      dateOnlyEdge === "end" ? 999 : 0,
      0,
    );
  }

  const fractionMatch = DATE_TIME_FRACTION.exec(value);
  const match = fractionMatch ?? DATE_TIME_WHOLE.exec(value);
  if (match === null) throw new RangeError("invalid timestamp syntax");
  const groups = match.groups;
  const zone = groups?.zone;
  if (zone === undefined) throw new RangeError("invalid timestamp syntax");
  const fraction = groups?.fraction;
  const millisecond = fraction === undefined ? 0 : Number(fraction.padEnd(3, "0"));

  const year = Number(groups?.year);
  const month = Number(groups?.month);
  const day = Number(groups?.day);
  const hour = Number(groups?.hour);
  const minute = Number(groups?.minute);
  const second = Number(groups?.second);
  if (!validDate(year, month, day) || hour > 23 || minute > 59 || second > 59) {
    throw new RangeError("invalid calendar or time component");
  }

  let offsetMinutes = 0;
  if (zone !== "Z" && zone !== "z") {
    const offsetHours = Number(zone.slice(1, 3));
    const offsetRemainder = Number(zone.slice(4, 6));
    if (offsetHours > 23 || offsetRemainder > 59) {
      throw new RangeError("invalid timezone offset");
    }
    const sign = zone[0] === "+" ? 1 : -1;
    offsetMinutes = sign * (offsetHours * 60 + offsetRemainder);
  }

  return parsedInstant(year, month, day, hour, minute, second, millisecond, offsetMinutes);
}
