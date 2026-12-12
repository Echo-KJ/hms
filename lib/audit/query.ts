import { z } from "zod";

export const AUDIT_ISO_TIMESTAMP_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

const AUDIT_UUID_SCHEMA = z.uuid();
const YMD_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export interface AuditCursor {
  createdAt: string;
  id: string;
}

export interface AuditLogFilterInput {
  fromDate?: string | null;
  toDate?: string | null;
  actorUserId?: string | null;
  action?: string | null;
  propertyId?: string | null;
}

const SENSITIVE_KEY_PATTERN =
  /token_hash|raw_token|token|password|secret|api_key|service_role|authorization/i;

/**
 * Strictly validates a keyset pagination cursor (created_at ISO string + UUID id)
 * without converting created_at through JS Date so sub-millisecond microseconds stay intact.
 */
export function parseAuditCursor(
  createdAtRaw: string | null | undefined,
  idRaw: string | null | undefined
):
  | { status: "none" }
  | { status: "valid"; cursor: AuditCursor }
  | { status: "invalid" } {
  const hasCreated = Boolean(createdAtRaw && createdAtRaw.length > 0);
  const hasId = Boolean(idRaw && idRaw.length > 0);

  if (!hasCreated && !hasId) {
    return { status: "none" };
  }
  if (!hasCreated || !hasId) {
    return { status: "invalid" };
  }

  if (!AUDIT_ISO_TIMESTAMP_REGEX.test(createdAtRaw!)) {
    return { status: "invalid" };
  }
  const parsedId = AUDIT_UUID_SCHEMA.safeParse(idRaw);
  if (!parsedId.success) {
    return { status: "invalid" };
  }

  return {
    status: "valid",
    cursor: {
      createdAt: createdAtRaw!,
      id: parsedId.data,
    },
  };
}

/**
 * Builds the PostgREST keyset filter expression for descending (created_at, id) order.
 * Only accepts a validated AuditCursor object.
 */
export function buildAuditKeysetOrFilter(cursor: AuditCursor): string {
  if (
    !AUDIT_ISO_TIMESTAMP_REGEX.test(cursor.createdAt) ||
    !AUDIT_UUID_SCHEMA.safeParse(cursor.id).success
  ) {
    throw new Error("Invalid audit cursor supplied to keyset filter.");
  }
  return `created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`;
}

/**
 * Resolves a local calendar date (YYYY-MM-DD) boundary in the given IANA timezone to UTC ISO.
 */
export function zonedDateBoundaryToUtcIso(
  ymd: string,
  boundary: "start" | "end",
  timeZone: string
): string | null {
  if (!YMD_DATE_REGEX.test(ymd)) {
    return null;
  }

  const [yStr, mStr, dStr] = ymd.split("-");
  const year = Number.parseInt(yStr, 10);
  const month = Number.parseInt(mStr, 10);
  const day = Number.parseInt(dStr, 10);

  const hour = boundary === "start" ? 0 : 23;
  const minute = boundary === "start" ? 0 : 59;
  const second = boundary === "start" ? 0 : 59;
  const ms = boundary === "start" ? 0 : 999;

  // Verify calendar validity (e.g. reject 2026-02-31)
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() + 1 !== month ||
    calendarCheck.getUTCDate() !== day
  ) {
    return null;
  }

  const guessUtc = Date.UTC(year, month - 1, day, hour, minute, second, ms);

  const getOffsetMs = (utcMs: number, zone: string): number => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(utcMs));

    const map = new Map<string, number>();
    for (const p of parts) {
      if (p.type !== "literal") {
        map.set(p.type, Number.parseInt(p.value, 10));
      }
    }

    const renderedAsUtc = Date.UTC(
      map.get("year")!,
      map.get("month")! - 1,
      map.get("day")!,
      map.get("hour")!,
      map.get("minute")!,
      map.get("second")!,
      ms
    );
    return renderedAsUtc - utcMs;
  };

  let safeZone = timeZone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date(guessUtc));
  } catch {
    safeZone = "UTC";
  }

  const firstOffset = getOffsetMs(guessUtc, safeZone);
  const firstPass = guessUtc - firstOffset;
  const secondOffset = getOffsetMs(firstPass, safeZone);
  return new Date(guessUtc - secondOffset).toISOString();
}

/**
 * Recursively redacts any sensitive/secret keys from audit metadata before display.
 */
export function redactAuditMetadata(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactAuditMetadata);
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactAuditMetadata(v);
      }
    }
    return out;
  }
  return value;
}

export interface VisibleActorRow {
  actor_user_id: string | null;
}

/**
 * Collects unique non-null actor IDs only from rows visible to the caller.
 */
export function extractVisibleActorIds(rows: readonly VisibleActorRow[]): string[] {
  const seen = new Set<string>();
  for (const r of rows) {
    if (r.actor_user_id) {
      seen.add(r.actor_user_id);
    }
  }
  return Array.from(seen);
}
