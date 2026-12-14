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
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?([Zz]|[+-]\d{2}:\d{2})$/;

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

  const dateTimeMatch = DATE_TIME.exec(value);
  if (dateTimeMatch === null) throw new RangeError("invalid timestamp syntax");

  const year = Number(dateTimeMatch[1]);
  const month = Number(dateTimeMatch[2]);
  const day = Number(dateTimeMatch[3]);
  const hour = Number(dateTimeMatch[4]);
  const minute = Number(dateTimeMatch[5]);
  const second = Number(dateTimeMatch[6]);
  const millisecond = Number((dateTimeMatch[7] ?? "").padEnd(3, "0"));
  const zone = dateTimeMatch[8]!;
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
