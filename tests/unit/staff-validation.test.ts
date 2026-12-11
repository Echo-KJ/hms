import { describe, expect, it } from "vitest";
import { toFieldErrors } from "@/lib/validation/auth";
import {
  acceptInvitationSchema,
  createInvitationSchema,
  revokeInvitationSchema,
  toggleMembershipActiveSchema,
  updateMembershipRoleSchema,
} from "@/lib/validation/staff";

const VALID_UUID = "00000000-0000-4000-8000-000000000001";
const VALID_TOKEN = "AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0";

describe("Staff & Invitation Zod schemas", () => {
  it("normalizes email and enforces org-wide vs property-scoped propertyId rules", () => {
    const orgWide = createInvitationSchema.safeParse({
      email: "  New.Admin@Hotel.IN ",
      role: "org_admin",
      propertyId: "",
    });
    expect(orgWide.success).toBe(true);
    if (orgWide.success) {
      expect(orgWide.data).toEqual({
        email: "new.admin@hotel.in",
        role: "org_admin",
        propertyId: null,
      });
    }

    const propScoped = createInvitationSchema.safeParse({
      email: "desk@hotel.in",
      role: "front_desk",
      propertyId: VALID_UUID,
    });
    expect(propScoped.success).toBe(true);

    const orgWithProp = createInvitationSchema.safeParse({
      email: "owner@hotel.in",
      role: "owner",
      propertyId: VALID_UUID,
    });
    expect(orgWithProp.success).toBe(false);
    if (!orgWithProp.success) {
      expect(toFieldErrors(orgWithProp.error).propertyId?.[0]).toMatch(
        /must not be bound/i
      );
    }

    const propWithoutProp = createInvitationSchema.safeParse({
      email: "hk@hotel.in",
      role: "housekeeping",
      propertyId: "",
    });
    expect(propWithoutProp.success).toBe(false);
    if (!propWithoutProp.success) {
      expect(toFieldErrors(propWithoutProp.error).propertyId?.[0]).toMatch(
        /select a property/i
      );
    }
  });

  it("validates updateMembershipRoleSchema, toggleMembershipActiveSchema, revokeInvitationSchema, and acceptInvitationSchema", () => {
    expect(
      updateMembershipRoleSchema.safeParse({
        membershipId: VALID_UUID,
        role: "accounting",
      }).success
    ).toBe(true);
    expect(
      updateMembershipRoleSchema.safeParse({
        membershipId: "bad-id",
        role: "accounting",
      }).success
    ).toBe(false);

    const parsedToggle = toggleMembershipActiveSchema.safeParse({
      membershipId: VALID_UUID,
      nextIsActive: "false",
    });
    expect(parsedToggle.success).toBe(true);
    if (parsedToggle.success) {
      expect(parsedToggle.data.nextIsActive).toBe(false);
    }
    expect(
      toggleMembershipActiveSchema.safeParse({
        membershipId: VALID_UUID,
        nextIsActive: "maybe",
      }).success
    ).toBe(false);

    expect(revokeInvitationSchema.safeParse({ invitationId: VALID_UUID }).success).toBe(true);
    expect(revokeInvitationSchema.safeParse({ invitationId: "bad" }).success).toBe(false);

    expect(acceptInvitationSchema.safeParse({ token: VALID_TOKEN }).success).toBe(true);
    expect(acceptInvitationSchema.safeParse({ token: "too-short" }).success).toBe(false);
  });
});
