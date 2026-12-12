/**
 * Formats integer paise to a user-facing currency display string (e.g. "₹4,500" or "₹4,500.50").
 */
export function formatPaiseToRupees(
  paise: number,
  currencyCode: string = "INR"
): string {
  const amount = paise / 100;
  const fractionDigits = paise % 100 === 0 ? 0 : 2;
  const locale = currencyCode === "INR" ? "en-IN" : "en-US";
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: currencyCode,
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currencyCode} ${amount.toFixed(fractionDigits)}`;
  }
}

/**
 * Converts integer paise to a clean decimal string suitable for HTML rupee inputs.
 */
export function paiseToRupeeInput(paise: number): string {
  if (paise % 100 === 0) {
    return String(paise / 100);
  }
  return (paise / 100).toFixed(2);
}

/**
 * Extracts numeric offset in minutes (UTC -> target zone) for an instant using Intl.
 */
function getZoneOffsetMinutes(utcMs: number, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

  const parts = formatter.formatToParts(new Date(utcMs));
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") {
      map[part.type] = part.value;
    }
  }
  const hour = map.hour === "24" ? 0 : Number.parseInt(map.hour, 10);
  const zonedAsUtc = Date.UTC(
    Number.parseInt(map.year, 10),
    Number.parseInt(map.month, 10) - 1,
    Number.parseInt(map.day, 10),
    hour,
    Number.parseInt(map.minute, 10),
    Number.parseInt(map.second, 10)
  );
  return Math.round((zonedAsUtc - utcMs) / 60000);
}

/**
 * Converts a local date ("YYYY-MM-DD") and time ("HH:MM") in the property's IANA timezone
 * into a UTC ISO timestamp string without relying on the browser's OS timezone.
 */
export function localDateTimeInZoneToUtcIso(
  dateStr: string,
  timeStr: string,
  timeZone: string
): string | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  const timeMatch = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(timeStr.trim());
  if (!dateMatch || !timeMatch) {
    return null;
  }

  const year = Number.parseInt(dateMatch[1], 10);
  const month = Number.parseInt(dateMatch[2], 10);
  const day = Number.parseInt(dateMatch[3], 10);
  const hour = Number.parseInt(timeMatch[1], 10);
  const minute = Number.parseInt(timeMatch[2], 10);

  const checkDate = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return null;
  }

  try {
    const naiveUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0);
    const offset1 = getZoneOffsetMinutes(naiveUtcMs, timeZone);
    const candidate1 = naiveUtcMs - offset1 * 60000;
    const offset2 = getZoneOffsetMinutes(candidate1, timeZone);
    const resolvedMs =
      offset1 === offset2 ? candidate1 : naiveUtcMs - offset2 * 60000;
    return new Date(resolvedMs).toISOString();
  } catch {
    return null;
  }
}

/**
 * Converts a UTC ISO timestamp to ("YYYY-MM-DD", "HH:MM") in the property timezone
 * for prefilling form inputs.
 */
export function utcIsoToLocalDateAndTime(
  iso: string,
  timeZone: string = "UTC"
): { date: string; time: string } {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return { date: "", time: "" };
  }
  const format = (zone: string) => {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(date);
    const map: Record<string, string> = {};
    for (const part of parts) {
      if (part.type !== "literal") {
        map[part.type] = part.value;
      }
    }
    const hh = map.hour === "24" ? "00" : map.hour;
    return {
      date: `${map.year}-${map.month}-${map.day}`,
      time: `${hh}:${map.minute}`,
    };
  };

  try {
    return format(timeZone);
  } catch {
    return format("UTC");
  }
}
