import { describe, expect, it } from "vitest";
import {
  resolveActiveMembership,
  type MembershipRecord,
  type OrgSummary,
  type PropertySummary,
} from "@/lib/auth/membership";

const orgA: OrgSummary = { id: "org-a", name: "Org Alpha", slug: "org-alpha" };
const orgB: OrgSummary = { id: "org-b", name: "Org Beta", slug: "org-beta" };

const propA1: PropertySummary = {
  id: "prop-a1",
  org_id: "org-a",
  name: "Alpha Goa",
  code: "A1",
  timezone: "Asia/Kolkata",
  currency_code: "INR",
  is_active: true,
};

const propA2: PropertySummary = {
  id: "prop-a2",
  org_id: "org-a",
  name: "Alpha Jaipur",
  code: "A2",
  timezone: "Asia/Kolkata",
  currency_code: "INR",
  is_active: true,
};

const propAInactive: PropertySummary = {
  id: "prop-a3",
  org_id: "org-a",
  name: "Alpha Closed",
  code: "A3",
  timezone: "Asia/Kolkata",
  currency_code: "INR",
  is_active: false,
};

const propB1: PropertySummary = {
  id: "prop-b1",
  org_id: "org-b",
  name: "Beta Delhi",
  code: "B1",
  timezone: "Asia/Kolkata",
  currency_code: "INR",
  is_active: true,
};

describe("resolveActiveMembership", () => {
  it("returns null when user has no memberships or only inactive memberships", () => {
    expect(resolveActiveMembership([], [propA1])).toBeNull();

    const inactiveOnly: MembershipRecord[] = [
      {
        id: "m1",
        org_id: "org-a",
        property_id: null,
        role: "owner",
        is_active: false,
        organization: orgA,
      },
    ];
    expect(resolveActiveMembership(inactiveOnly, [propA1], "org-a", "prop-a1")).toBeNull();
  });

  it("ignores spoofed or stale cookie org_id and falls back to an active membership", () => {
    const memberships: MembershipRecord[] = [
      {
        id: "m1",
        org_id: "org-a",
        property_id: "prop-a1",
        role: "front_desk",
        is_active: true,
        organization: orgA,
      },
      {
        id: "m2",
        org_id: "org-b",
        property_id: null,
        role: "owner",
        is_active: false, // deactivated in org-b
        organization: orgB,
      },
    ];

    const resolved = resolveActiveMembership(
      memberships,
      [propA1, propA2, propB1],
      "org-b",
      "prop-b1"
    );
    expect(resolved).not.toBeNull();
    expect(resolved!.activeOrg).toEqual(orgA);
    expect(resolved!.activeProperty).toEqual(propA1);
    expect(resolved!.activeRole).toBe("front_desk");
    expect(resolved!.availableOrgs).toEqual([orgA]);
  });

  it("restricts property-scoped staff to properties where they hold an active membership", () => {
    const memberships: MembershipRecord[] = [
      {
        id: "m1",
        org_id: "org-a",
        property_id: "prop-a1",
        role: "property_manager",
        is_active: true,
        organization: orgA,
      },
    ];

    // Cookie asks for prop-a2 (in same org), which manager is NOT assigned to
    const resolved = resolveActiveMembership(
      memberships,
      [propA1, propA2, propAInactive],
      "org-a",
      "prop-a2"
    );

    expect(resolved!.activeProperty).toEqual(propA1);
    expect(resolved!.accessibleProperties).toEqual([propA1]);
    expect(resolved!.activeRole).toBe("property_manager");
  });

  it("grants org-wide owner/org_admin access to all active properties in the org and skips inactive properties", () => {
    const memberships: MembershipRecord[] = [
      {
        id: "m1",
        org_id: "org-a",
        property_id: null,
        role: "owner",
        is_active: true,
        organization: orgA,
      },
    ];

    const resolved = resolveActiveMembership(
      memberships,
      [propA1, propA2, propAInactive],
      "org-a",
      "prop-a2"
    );

    expect(resolved!.activeRole).toBe("owner");
    expect(resolved!.activeProperty).toEqual(propA2);
    expect(resolved!.accessibleProperties).toEqual([propA1, propA2]);

    // Asking for inactive propA3 falls back to first active property
    const resolvedFallback = resolveActiveMembership(
      memberships,
      [propA1, propA2, propAInactive],
      "org-a",
      "prop-a3"
    );
    expect(resolvedFallback!.activeProperty).toEqual(propA1);
  });

  it("supports switching across multiple organizations and prioritizes highest role", () => {
    const memberships: MembershipRecord[] = [
      {
        id: "m1",
        org_id: "org-a",
        property_id: "prop-a1",
        role: "front_desk",
        is_active: true,
        organization: orgA,
      },
      {
        id: "m2",
        org_id: "org-b",
        property_id: null,
        role: "org_admin",
        is_active: true,
        organization: orgB,
      },
    ];

    const defaultPick = resolveActiveMembership(memberships, [propA1, propB1]);
    expect(defaultPick!.activeOrg).toEqual(orgB);
    expect(defaultPick!.activeRole).toBe("org_admin");
    expect(defaultPick!.availableOrgs).toHaveLength(2);

    const switched = resolveActiveMembership(
      memberships,
      [propA1, propB1],
      "org-a",
      "prop-a1"
    );
    expect(switched!.activeOrg).toEqual(orgA);
    expect(switched!.activeProperty).toEqual(propA1);
    expect(switched!.activeRole).toBe("front_desk");
  });

  it("handles a user whose only property is deactivated without crashing or falling through to another tenant", () => {
    const soloMemberships: MembershipRecord[] = [
      {
        id: "m1",
        org_id: "org-a",
        property_id: "prop-a3", // only property is propAInactive (is_active: false)
        role: "front_desk",
        is_active: true,
        organization: orgA,
      },
    ];

    const soloResolved = resolveActiveMembership(
      soloMemberships,
      [propAInactive],
      "org-a",
      "prop-a3"
    );
    expect(soloResolved).not.toBeNull();
    expect(soloResolved!.activeOrg).toEqual(orgA);
    expect(soloResolved!.activeProperty).toBeNull();
    expect(soloResolved!.accessibleProperties).toEqual([]);
    expect(soloResolved!.activeRole).toBe("front_desk");

    // Even if user also belongs to org-b, requesting org-a with deactivated prop does NOT fall through to org-b
    const multiMemberships: MembershipRecord[] = [
      ...soloMemberships,
      {
        id: "m2",
        org_id: "org-b",
        property_id: "prop-b1",
        role: "property_manager",
        is_active: true,
        organization: orgB,
      },
    ];
    const orgAResolved = resolveActiveMembership(
      multiMemberships,
      [propAInactive, propB1],
      "org-a",
      "prop-a3"
    );
    expect(orgAResolved).not.toBeNull();
    expect(orgAResolved!.activeOrg).toEqual(orgA);
    expect(orgAResolved!.activeProperty).toBeNull();
    expect(orgAResolved!.accessibleProperties).toEqual([]);
  });
});
