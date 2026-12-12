import type { StaffRole } from "@/lib/auth/membership";

export const ALL_STAFF_ROLES: readonly StaffRole[] = [
  "owner",
  "org_admin",
  "property_manager",
  "front_desk",
  "housekeeping",
  "accounting",
] as const;

export const ORG_WIDE_ROLES: readonly StaffRole[] = ["owner", "org_admin"] as const;

export const PROPERTY_SCOPED_ROLES: readonly StaffRole[] = [
  "property_manager",
  "front_desk",
  "housekeeping",
  "accounting",
] as const;

export const STAFF_ROLE_LABELS: Record<StaffRole, string> = {
  owner: "Owner",
  org_admin: "Org Admin",
  property_manager: "Property Manager",
  front_desk: "Front Desk",
  housekeeping: "Housekeeping",
  accounting: "Accounting",
};

export function isOrgWideRole(role: StaffRole): boolean {
  return role === "owner" || role === "org_admin";
}

export function isPropertyScopedRole(role: StaffRole): boolean {
  return !isOrgWideRole(role);
}

/**
 * Only owner, org_admin, and property_manager may access /staff and manage team members.
 * front_desk, housekeeping, and accounting see an "Access restricted" page and no nav link.
 */
export function canViewStaffPage(role: StaffRole): boolean {
  return role === "owner" || role === "org_admin" || role === "property_manager";
}

export function canViewSettingsPage(role: StaffRole): boolean {
  return role === "owner" || role === "org_admin" || role === "property_manager";
}

export function canTogglePropertyActive(role: StaffRole): boolean {
  return role === "owner" || role === "org_admin";
}

export function canViewAuditLogsPage(role: StaffRole): boolean {
  return role === "owner" || role === "org_admin" || role === "property_manager";
}

export function getInvitableRoles(actorRole: StaffRole): StaffRole[] {
  if (actorRole === "owner") {
    return [...ALL_STAFF_ROLES];
  }
  if (actorRole === "org_admin") {
    return ["org_admin", ...PROPERTY_SCOPED_ROLES];
  }
  if (actorRole === "property_manager") {
    return [...PROPERTY_SCOPED_ROLES];
  }
  return [];
}

export function canInviteRole(
  actorRole: StaffRole,
  actorManagedPropertyIds: readonly string[],
  targetRole: StaffRole,
  targetPropertyId: string | null
): boolean {
  if (!getInvitableRoles(actorRole).includes(targetRole)) {
    return false;
  }
  if (isOrgWideRole(targetRole)) {
    return targetPropertyId === null;
  }
  if (!targetPropertyId) {
    return false;
  }
  if (actorRole === "owner" || actorRole === "org_admin") {
    return true;
  }
  if (actorRole === "property_manager") {
    return actorManagedPropertyIds.includes(targetPropertyId);
  }
  return false;
}

export interface MembershipPermissionTarget {
  user_id: string;
  role: StaffRole;
  property_id: string | null;
}

function actorCanTouchTargetScope(
  actorRole: StaffRole,
  actorManagedPropertyIds: readonly string[],
  target: MembershipPermissionTarget
): boolean {
  if (target.role === "owner") {
    return actorRole === "owner" && target.property_id === null;
  }
  if (target.role === "org_admin") {
    return (
      (actorRole === "owner" || actorRole === "org_admin") &&
      target.property_id === null
    );
  }
  if (!target.property_id) {
    return false;
  }
  if (actorRole === "owner" || actorRole === "org_admin") {
    return true;
  }
  if (actorRole === "property_manager") {
    return actorManagedPropertyIds.includes(target.property_id);
  }
  return false;
}

/**
 * Returns the roles a target membership can be changed to (within the target's scope),
 * enforcing that nobody may demote/edit themselves and org_admin cannot edit or promote to owner.
 */
export function getEditableRolesForMember(
  actorRole: StaffRole,
  actorUserId: string,
  actorManagedPropertyIds: readonly string[],
  target: MembershipPermissionTarget
): StaffRole[] {
  if (target.user_id === actorUserId) {
    return [];
  }
  if (!actorCanTouchTargetScope(actorRole, actorManagedPropertyIds, target)) {
    return [];
  }

  if (target.property_id === null) {
    // Org-wide scope: owner <-> org_admin only (owner required to touch/promote owner)
    if (actorRole === "owner") {
      return ["owner", "org_admin"];
    }
    // org_admin cannot promote org_admin to owner or touch owner
    return [];
  }

  // Property scope: property_manager <-> front_desk <-> housekeeping <-> accounting
  return [...PROPERTY_SCOPED_ROLES];
}

export function canChangeMemberRole(
  actorRole: StaffRole,
  actorUserId: string,
  actorManagedPropertyIds: readonly string[],
  target: MembershipPermissionTarget,
  nextRole: StaffRole
): boolean {
  return getEditableRolesForMember(
    actorRole,
    actorUserId,
    actorManagedPropertyIds,
    target
  ).includes(nextRole);
}

/**
 * Nobody may deactivate or toggle themselves; otherwise actor must match target's scope/hierarchy.
 */
export function canToggleMemberActive(
  actorRole: StaffRole,
  actorUserId: string,
  actorManagedPropertyIds: readonly string[],
  target: MembershipPermissionTarget
): boolean {
  if (target.user_id === actorUserId) {
    return false;
  }
  return actorCanTouchTargetScope(actorRole, actorManagedPropertyIds, target);
}

export interface InvitationPermissionTarget {
  role: StaffRole;
  property_id: string | null;
}

export function canRevokeInvitation(
  actorRole: StaffRole,
  actorManagedPropertyIds: readonly string[],
  invite: InvitationPermissionTarget
): boolean {
  if (invite.role === "owner") {
    return actorRole === "owner";
  }
  if (invite.role === "org_admin") {
    return actorRole === "owner" || actorRole === "org_admin";
  }
  if (!invite.property_id) {
    return false;
  }
  if (actorRole === "owner" || actorRole === "org_admin") {
    return true;
  }
  if (actorRole === "property_manager") {
    return actorManagedPropertyIds.includes(invite.property_id);
  }
  return false;
}
