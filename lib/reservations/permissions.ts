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
