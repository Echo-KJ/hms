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
    const overdueMatch = /occupied by overdue reservation ([A-Z0-9]+)/i.exec(msg);
    if (overdueMatch) {
      return `Room is still occupied by overdue reservation ${overdueMatch[1]} (not yet checked out).`;
    }
    const occupiedMatch = /occupied by checked-in reservation ([A-Z0-9]+)/i.exec(msg);
    if (occupiedMatch) {
      return `Room is still occupied by checked-in reservation ${occupiedMatch[1]}. Check out that stay first.`;
    }
    const collideMatch = /collides with booking ([A-Z0-9]+)/i.exec(msg);
    if (collideMatch) {
      return `Stay window collides with reservation ${collideMatch[1]}. Choose another room or keep the planned check-out time (manager override).`;
    }
    if (/active maintenance block/i.test(msg)) {
      return "Room has an active maintenance block covering this check-in window.";
    }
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

  if (/only reserved bookings can be checked in/i.test(msg)) {
    return "Only reserved bookings can be checked in. Please reload.";
  }

  if (/only checked-in stays can be checked out/i.test(msg)) {
    return "Only checked-in stays can be checked out. Please reload.";
  }

  if (/stay guests can only be updated while reservation is checked_in/i.test(msg)) {
    return "Stay guests are frozen once checked out and can only be edited while checked in.";
  }

  if (/not ready for check-in/i.test(msg)) {
    return "Room is not physically ready (must be available) unless a manager overrides with a reason.";
  }

  if (/starting 12 hours before expected arrival/i.test(msg)) {
    return "Check-in opens 12 hours before expected arrival unless a manager overrides with a reason.";
  }

  if (/primary guest id type and last 4/i.test(msg)) {
    return "Primary guest ID type and last 4 characters are required before check-in (or manager override).";
  }

  if (/different room type/i.test(msg)) {
    return "Room swap at check-in must be to another room of the same room type.";
  }

  if (/at least one named adult/i.test(msg)) {
    return "At least one named adult is required for each room.";
  }

  if (/at least one active adult/i.test(msg)) {
    return "Each room must keep at least one active adult guest.";
  }

  if (/primary stay guest must remain active/i.test(msg)) {
    return "The primary guest must remain active in the stay register.";
  }

  if (/override reason is required|reason is required to keep planned/i.test(msg)) {
    return "An override reason is required for this option.";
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

  if (/exceeds front desk limit/i.test(msg)) {
    return "This charge is above the front desk limit. A manager must add it.";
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
