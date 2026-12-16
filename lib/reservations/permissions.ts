import type { StaffRole } from "@/lib/auth/membership";

/**
 * Housekeeping has zero access to guests, guest identities, reservations, or commercial bookings.
 * Accounting has read-only access to guests and reservations, and ZERO access to guest_identities.
 */
export function canViewReservationsPage(role: StaffRole): boolean {
  return role !== "housekeeping";
}

export function canManageReservations(role: StaffRole): boolean {
  return (
    role === "owner" ||
    role === "org_admin" ||
    role === "property_manager" ||
    role === "front_desk"
  );
}

export function canViewGuestIdentity(role: StaffRole): boolean {
  return (
    role === "owner" ||
    role === "org_admin" ||
    role === "property_manager" ||
    role === "front_desk"
  );
}

export function canCancelOrNoShowReservation(role: StaffRole): boolean {
  return canManageReservations(role);
}

/**
 * Only front_desk and management roles can check in, check out, view/edit stay guests,
 * or view/print the daily guest register (accounting sees reservations read-only without ID details).
 */
export function canCheckInOrOutReservation(role: StaffRole): boolean {
  return canManageReservations(role);
}

export function canOverrideCheckInRules(role: StaffRole): boolean {
  return (
    role === "owner" ||
    role === "org_admin" ||
    role === "property_manager"
  );
}

export function canViewStayGuests(role: StaffRole): boolean {
  return canManageReservations(role);
}

export function canViewDailyRegister(role: StaffRole): boolean {
  return canManageReservations(role);
}

export function canViewRoomOccupancy(role: StaffRole): boolean {
  return (
    role === "owner" ||
    role === "org_admin" ||
    role === "property_manager" ||
    role === "front_desk" ||
    role === "housekeeping" ||
    role === "accounting"
  );
}
