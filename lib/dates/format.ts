/**
 * Formats an ISO UTC timestamp string into the specified IANA property timezone
 * (falling back cleanly to UTC if an unrecognized timezone is passed).
 */
export function formatTimestampInTimezone(
  isoTimestamp: string,
  timeZone: string = "UTC"
): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    return isoTimestamp;
  }

  const formatWithZone = (zone: string) =>
    new Intl.DateTimeFormat("en-GB", {
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
      timeZone: zone,
      timeZoneName: "short",
    }).format(date);

  try {
    return formatWithZone(timeZone);
  } catch {
    return formatWithZone("UTC");
  }
}
