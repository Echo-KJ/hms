/**
 * Maps PostgreSQL / Supabase errors from Phase 2a tables and RPCs into plain user messages.
 */
export function mapRoomsDbError(
  error: { code?: string; message?: string },
  fallback: string
): string {
  const msg = error.message ?? "";

  if (
    /status changed concurrently/i.test(msg) ||
    /already in status/i.test(msg)
  ) {
    return "Someone already changed this room, please reload.";
  }

  if (error.code === "23P01") {
    return "This room already has an active block covering part of that time window.";
  }

  if (/rooms already exist:/i.test(msg)) {
    const detail = msg.replace(/^rooms already exist:\s*/i, "").trim();
    return `These room numbers already exist: ${detail}. No rooms were created.`;
  }

  if (error.code === "23505") {
    if (/room_types/i.test(msg) || /uq_room_types/i.test(msg)) {
      return "A room type with this code already exists for this property.";
    }
    if (/concurrently/i.test(msg)) {
      return "One or more room numbers were created by someone else at the same time. Please reload and try again.";
    }
    return "This room number already exists (or was retired earlier) for this property.";
  }

  if (/while active rooms reference it/i.test(msg)) {
    return "Cannot deactivate this room type while active rooms still use it. Move or retire those rooms first.";
  }

  if (/inactive room type/i.test(msg)) {
    return "Selected room type is inactive. Choose an active room type first.";
  }

  if (/active or upcoming allocations/i.test(msg)) {
    return "Cannot retire this room while it has an active or upcoming block. Release the block first.";
  }

  if (/inactive room/i.test(msg)) {
    return "This room is retired and cannot be changed or blocked until reactivated.";
  }

  if (/inactive property/i.test(msg)) {
    return "Cannot modify rooms or blocks while the property is inactive.";
  }

  if (/more than 1 day in the past/i.test(msg)) {
    return "Block start time cannot be more than 1 day in the past.";
  }

  if (/exceed 366 days/i.test(msg)) {
    return "Block duration cannot exceed 366 days.";
  }

  if (/invalid room status transition/i.test(msg)) {
    return "That room status change is not allowed from its current state. Please reload.";
  }

  if (error.code === "42501") {
    return "You do not have permission to perform this action.";
  }

  if (error.code === "23514") {
    return "One or more values failed required format, range, or length rules.";
  }

  if (error.code === "23503") {
    return "The selected room or room type does not belong to this property.";
  }

  return fallback;
}
