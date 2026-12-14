import {
  addDaysToDateKey,
  getDayRangeUtcIsoInZone,
} from "@/lib/reservations/dates";

export interface AvailabilityAllocationRow {
  id: string;
  room_id: string;
  kind: "block" | "stay";
  block_type: string | null;
  reservation_id: string | null;
  starts_at: string;
  ends_at: string;
  reason: string | null;
  status: string;
}

export interface AvailabilityReservationMeta {
  id: string;
  reservationCode: string;
  guestName: string;
  status: string;
}

export type AvailabilityCellState =
  | { kind: "free"; dateKey: string }
  | {
      kind: "reserved";
      dateKey: string;
      reservationId: string;
      reservationCode: string;
      guestName: string;
    }
  | {
      kind: "blocked";
      dateKey: string;
      blockType: string;
      reason: string | null;
    };

/**
 * Computes Free / Reserved / Blocked cell state for one room across the given calendar days
 * in the property's timezone using half-open [startIso, endIso) overlap checks against
 * pre-fetched active allocations from a single window query.
 */
export function buildRoomAvailabilityRowCells(
  dateKeys: readonly string[],
  timeZone: string,
  roomAllocations: readonly AvailabilityAllocationRow[],
  reservationMetaById: ReadonlyMap<string, AvailabilityReservationMeta>
): AvailabilityCellState[] {
  const dayRanges = dateKeys.map((dateKey) => ({
    dateKey,
    ...getDayRangeUtcIsoInZone(dateKey, timeZone),
  }));

  return dayRanges.map(({ dateKey, startIso, endIso }) => {
    const startMs = Date.parse(startIso);
    const endMs = Date.parse(endIso);

    const overlapping = roomAllocations.filter((a) => {
      if (a.status !== "active") return false;
      const aStart = Date.parse(a.starts_at);
      const aEnd = Date.parse(a.ends_at);
      return aStart < endMs && aEnd > startMs;
    });

    const stay = overlapping.find((a) => a.kind === "stay" && a.reservation_id);
    if (stay && stay.reservation_id) {
      const meta = reservationMetaById.get(stay.reservation_id);
      return {
        kind: "reserved",
        dateKey,
        reservationId: stay.reservation_id,
        reservationCode: meta?.reservationCode ?? "BOOKED",
        guestName: meta?.guestName ?? "Guest",
      };
    }

    const block = overlapping.find((a) => a.kind === "block");
    if (block) {
      return {
        kind: "blocked",
        dateKey,
        blockType: block.block_type ?? "out_of_service",
        reason: block.reason,
      };
    }

    return { kind: "free", dateKey };
  });
}

export function buildAvailabilityDateWindow(
  startDateKey: string,
  dayCount: 7 | 14,
  timeZone: string
): {
  dateKeys: string[];
  windowStartIso: string;
  windowEndIso: string;
} {
  const dateKeys = Array.from({ length: dayCount }, (_, idx) =>
    addDaysToDateKey(startDateKey, idx)
  );
  const windowStartIso = getDayRangeUtcIsoInZone(dateKeys[0], timeZone).startIso;
  const windowEndIso = getDayRangeUtcIsoInZone(
    dateKeys[dateKeys.length - 1],
    timeZone
  ).endIso;
  return { dateKeys, windowStartIso, windowEndIso };
}
