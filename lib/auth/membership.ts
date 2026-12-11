export type StaffRole =
  | "owner"
  | "org_admin"
  | "property_manager"
  | "front_desk"
  | "housekeeping"
  | "accounting";

export interface OrgSummary {
  id: string;
  name: string;
  slug: string;
}

export interface PropertySummary {
  id: string;
  org_id: string;
  name: string;
  code: string;
  timezone: string;
  currency_code: string;
  is_active: boolean;
}

export interface MembershipRecord {
  id: string;
  org_id: string;
  property_id: string | null;
  role: StaffRole;
  is_active: boolean;
  organization: OrgSummary;
}

export interface ResolvedTenant {
  activeOrg: OrgSummary;
  activeProperty: PropertySummary | null;
  activeRole: StaffRole;
  accessibleProperties: PropertySummary[];
  availableOrgs: OrgSummary[];
}

const ROLE_PRIORITY: Record<StaffRole, number> = {
  owner: 6,
  org_admin: 5,
  property_manager: 4,
  accounting: 3,
  front_desk: 2,
  housekeeping: 1,
};

const ORG_WIDE_ROLES = new Set<StaffRole>(["owner", "org_admin"]);

function sortByPriorityDesc(a: MembershipRecord, b: MembershipRecord): number {
  return ROLE_PRIORITY[b.role] - ROLE_PRIORITY[a.role];
}

/**
 * Resolves the active org, property, and role exclusively from active
 * staff_memberships rows (never trusting profiles.org_id or unverified cookies).
 */
export function resolveActiveMembership(
  memberships: MembershipRecord[],
  properties: PropertySummary[],
  requestedOrgId?: string | null,
  requestedPropertyId?: string | null
): ResolvedTenant | null {
  const activeMemberships = memberships
    .filter((m) => m.is_active)
    .sort(sortByPriorityDesc);

  if (activeMemberships.length === 0) {
    return null;
  }

  const availableOrgsMap = new Map<string, OrgSummary>();
  for (const m of activeMemberships) {
    if (!availableOrgsMap.has(m.org_id)) {
      availableOrgsMap.set(m.org_id, m.organization);
    }
  }
  const availableOrgs = Array.from(availableOrgsMap.values());

  // Use requested org ONLY if the user holds an active membership in it
  const hasRequestedOrg =
    Boolean(requestedOrgId) &&
    activeMemberships.some((m) => m.org_id === requestedOrgId);

  const selectedOrgId = hasRequestedOrg
    ? requestedOrgId!
    : activeMemberships[0].org_id;

  const orgMemberships = activeMemberships.filter(
    (m) => m.org_id === selectedOrgId
  );

  const orgWideMembership = orgMemberships.find(
    (m) => m.property_id === null && ORG_WIDE_ROLES.has(m.role)
  );

  const activeOrgProperties = properties.filter(
    (p) => p.org_id === selectedOrgId && p.is_active
  );

  const accessibleProperties = orgWideMembership
    ? activeOrgProperties
    : activeOrgProperties.filter((p) =>
        orgMemberships.some((m) => m.property_id === p.id)
      );

  // Pick active property only if accessible; fallback to first accessible property
  const requestedProperty =
    requestedPropertyId
      ? accessibleProperties.find((p) => p.id === requestedPropertyId) ?? null
      : null;

  const activeProperty = requestedProperty ?? accessibleProperties[0] ?? null;

  // Determine effective role for the active property (org-wide role takes precedence)
  const propertyMembership = activeProperty
    ? orgMemberships.find((m) => m.property_id === activeProperty.id)
    : undefined;

  const activeMembership =
    orgWideMembership ?? propertyMembership ?? orgMemberships[0];

  return {
    activeOrg: activeMembership.organization,
    activeProperty,
    activeRole: activeMembership.role,
    accessibleProperties,
    availableOrgs,
  };
}
