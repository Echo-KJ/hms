import type { StaffRole } from "@/lib/auth/membership";
import type { RoomStatus } from "@/lib/validation/rooms";

export const CYCLE_TRANSITIONS: Record<RoomStatus, readonly RoomStatus[]> = {
  dirty: ["cleaning"],
  cleaning: ["cleaned"],
  cleaned: ["inspected"],
  inspected: ["available"],
  available: ["dirty"],
};

const HOUSEKEEPING_TRANSITIONS: Partial<Record<RoomStatus, readonly RoomStatus[]>> = {
  dirty: ["cleaning"],
  cleaning: ["cleaned"],
};

const FRONT_DESK_TRANSITIONS: Partial<Record<RoomStatus, readonly RoomStatus[]>> = {
  cleaned: ["inspected"],
  inspected: ["available"],
  available: ["dirty"],
};

export function canManageRoomInventory(role: StaffRole): boolean {
  return (
    role === "owner" || role === "org_admin" || role === "property_manager"
  );
}

export function canManageRoomBlocks(role: StaffRole): boolean {
  return (
    role === "owner" || role === "org_admin" || role === "property_manager"
  );
}

/**
 * housekeeping sees rooms on the cleaning board only; commercial room-type setup & rates are restricted for housekeeping.
 */
export function canViewRoomTypesPage(role: StaffRole): boolean {
  return role !== "housekeeping";
}

export function getAllowedNextRoomStatuses(
  role: StaffRole,
  currentStatus: RoomStatus
): readonly RoomStatus[] {
  if (role === "accounting") {
    return [];
  }
  if (canManageRoomInventory(role)) {
    return CYCLE_TRANSITIONS[currentStatus];
  }
  if (role === "housekeeping") {
    return HOUSEKEEPING_TRANSITIONS[currentStatus] ?? [];
  }
  if (role === "front_desk") {
    return FRONT_DESK_TRANSITIONS[currentStatus] ?? [];
  }
  return [];
}

export function canTransitionRoomStatus(
  role: StaffRole,
  fromStatus: RoomStatus,
  toStatus: RoomStatus
): boolean {
  return getAllowedNextRoomStatuses(role, fromStatus).includes(toStatus);
}
