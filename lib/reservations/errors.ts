/**
 * Maps PostgreSQL / Supabase errors from Phase 2b-1 reservation & guest tables/RPCs
 * into plain user-facing messages.
 */
export function mapReservationDbError(
  error: { code?: string; message?: string },
  fallback: string
): string {
  const msg = error.message ?? "";

  if (error.code === "23P01") {
    return "That room was just booked by someone else. Pick another.";
  }

  if (error.code === "23505") {
    if (/idempotency/i.test(msg)) {
      return "This booking may already be saved. Check the reservations list before trying again.";
    }
    return "A duplicate reservation record already exists. Please reload.";
  }

  if (/exceeds capacity/i.test(msg)) {
    return "Selected guest count exceeds the maximum capacity for one of the chosen rooms.";
  }

  if (/more than 1 day in the past|24 hours in the past/i.test(msg)) {
    return "Arrival time cannot be more than 24 hours in the past.";
  }

  if (/366 days/i.test(msg)) {
    return "Arrival date cannot be more than 366 days in the future.";
  }

  if (/before its expected arrival time/i.test(msg)) {
    return "Cannot mark a reservation as no-show before its expected arrival time.";
  }

  if (/cancellation reason is required/i.test(msg)) {
    return "A cancellation reason is required.";
  }

  if (/only reserved bookings/i.test(msg)) {
    return "This reservation is no longer active in reserved state. Please reload.";
  }

  if (/inactive property/i.test(msg)) {
    return "Reservations cannot be modified while the property is inactive.";
  }

  if (/inactive guest/i.test(msg)) {
    return "The selected guest profile is inactive.";
  }

  if (/retired and cannot be booked/i.test(msg)) {
    return "One of the selected rooms is retired and cannot be booked.";
  }

  if (/room type for room .* is inactive/i.test(msg)) {
    return "One of the selected room types is inactive and cannot be booked.";
  }

  if (/fixed_checkout.*not yet supported|not supported/i.test(msg)) {
    return "Only rolling 24-hour stay policy is currently supported.";
  }

  if (error.code === "42501") {
    return "You do not have permission to perform this action.";
  }

  if (error.code === "23514") {
    return "One or more values failed required format, capacity, or range rules.";
  }

  if (error.code === "23503") {
    return "Selected guest or room does not belong to this property.";
  }

  return fallback;
}
