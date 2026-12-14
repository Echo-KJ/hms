import { localDateTimeInZoneToUtcIso } from "@/lib/rooms/format";

export function getCurrentTimestampMs(): number {
  return Date.now();
}

/**
 * Formats an ISO UTC timestamp string in 12-hour clock (AM/PM) inside the property's IANA timezone.
 */
export function formatDateTime12hInZone(
  isoTimestamp: string,
  timeZone: string = "UTC"
): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    return isoTimestamp;
  }

  const formatWithZone = (zone: string) =>
    new Intl.DateTimeFormat("en-IN", {
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZone: zone,
      timeZoneName: "short",
    })
      .format(date)
      .replace(/\b(am|pm)\b/gi, (m) => m.toUpperCase());

  try {
    return formatWithZone(timeZone);
  } catch {
    return formatWithZone("UTC");
  }
}

/**
 * Returns the current "YYYY-MM-DD" calendar date in the property's IANA timezone.
 */
export function getDateKeyInZone(
  isoOrDate: string | Date,
  timeZone: string = "UTC"
): string {
  const date = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const format = (zone: string) => {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const map: Record<string, string> = {};
    for (const part of parts) {
      if (part.type !== "literal") map[part.type] = part.value;
    }
    return `${map.year}-${map.month}-${map.day}`;
  };

  try {
    return format(timeZone);
  } catch {
    return format("UTC");
  }
}

export function addDaysToDateKey(dateKey: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim());
  if (!match) {
    throw new Error(`Invalid YYYY-MM-DD date key: ${dateKey}`);
  }
  const utc = new Date(
    Date.UTC(
      Number.parseInt(match[1], 10),
      Number.parseInt(match[2], 10) - 1,
      Number.parseInt(match[3], 10) + days
    )
  );
  return utc.toISOString().slice(0, 10);
}

/**
 * Computes half-open [startIso, endIso) UTC timestamps for a calendar day "YYYY-MM-DD"
 * in the property's IANA timezone (DST-safe).
 */
export function getDayRangeUtcIsoInZone(
  dateKey: string,
  timeZone: string = "UTC"
): { startIso: string; endIso: string } {
  const nextDateKey = addDaysToDateKey(dateKey, 1);
  const startIso =
    localDateTimeInZoneToUtcIso(dateKey, "00:00", timeZone) ??
    `${dateKey}T00:00:00.000Z`;
  const endIso =
    localDateTimeInZoneToUtcIso(nextDateKey, "00:00", timeZone) ??
    `${nextDateKey}T00:00:00.000Z`;
  return { startIso, endIso };
}

export function formatShortDayLabel(dateKey: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim());
  if (!match) return dateKey;
  const dt = new Date(
    Date.UTC(
      Number.parseInt(match[1], 10),
      Number.parseInt(match[2], 10) - 1,
      Number.parseInt(match[3], 10)
    )
  );
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC",
    weekday: "short",
    day: "2-digit",
    month: "short",
  }).format(dt);
}
