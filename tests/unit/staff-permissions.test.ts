import { describe, expect, it } from "vitest";
import { sanitizeNextPath } from "@/lib/auth/next-path";
import { formatTimestampInTimezone } from "@/lib/dates/format";
import {
  canChangeMemberRole,
  canInviteRole,
  canRevokeInvitation,
  canToggleMemberActive,
  canViewStaffPage,
  getEditableRolesForMember,
  getInvitableRoles,
} from "@/lib/staff/permissions";
import {
  computeInviteExpiryIso,
  generateInviteToken,
  hashInviteToken,
  INVITE_EXPIRY_DAYS,
  INVITE_TOKEN_REGEX,
} from "@/lib/staff/tokens";

describe("sanitizeNextPath", () => {
  const validToken = "AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0"; // 43 chars

  it("accepts existing safe static paths and valid 43-char /invite/[token] paths", () => {
    expect(validToken).toHaveLength(43);
    expect(sanitizeNextPath("/dashboard")).toBe("/dashboard");
    expect(sanitizeNextPath("/onboarding")).toBe("/onboarding");
    expect(sanitizeNextPath("/auth/reset-password")).toBe("/auth/reset-password");
    expect(sanitizeNextPath("/staff")).toBe("/staff");
    expect(sanitizeNextPath("/settings")).toBe("/settings");
    expect(sanitizeNextPath("/audit-logs")).toBe("/audit-logs");
    expect(sanitizeNextPath(`/invite/${validToken}`)).toBe(`/invite/${validToken}`);
  });

  it("rejects open redirects, wrong invite token lengths, disallowed characters, encoded sequences, and unknown paths", () => {
    expect(sanitizeNextPath(null)).toBeNull();
    expect(sanitizeNextPath(undefined)).toBeNull();
    expect(sanitizeNextPath("")).toBeNull();
    expect(sanitizeNextPath("//evil.com")).toBeNull();
    expect(sanitizeNextPath("/\\evil.com")).toBeNull();
    expect(sanitizeNextPath("https://evil.com")).toBeNull();
    expect(sanitizeNextPath("https://evil.com/dashboard")).toBeNull();
    expect(sanitizeNextPath("/dashboard?foo=bar")).toBeNull();
    expect(sanitizeNextPath("/dashboard/extra")).toBeNull();
    expect(sanitizeNextPath("/unknown")).toBeNull();
    expect(sanitizeNextPath("/invite/")).toBeNull();
    expect(sanitizeNextPath("/invite/short")).toBeNull();
    expect(sanitizeNextPath(`/invite/${validToken.slice(0, 42)}`)).toBeNull();
    expect(sanitizeNextPath(`/invite/${validToken}A`)).toBeNull();
    expect(sanitizeNextPath(`/invite/${validToken}/extra`)).toBeNull();
    expect(sanitizeNextPath(`/invite/${validToken.slice(0, 42)}!`)).toBeNull();
    expect(sanitizeNextPath(`/invite/${validToken}?x=1`)).toBeNull();
    expect(sanitizeNextPath("/invite/%2fevil")).toBeNull();
    expect(sanitizeNextPath(`/invite/${validToken.slice(0, 40)}%2F`)).toBeNull();
    expect(sanitizeNextPath("/dashboard%2F..")).toBeNull();
    expect(sanitizeNextPath("/invite/../dashboard")).toBeNull();
    expect(sanitizeNextPath("/invite/%2e%2e/dashboard")).toBeNull();
    expect(sanitizeNextPath("/../dashboard")).toBeNull();
  });
});

describe("Invite tokens and expiry helpers", () => {
  it("generates a 43-char base64url token, 64-char hex sha256 hash, and 7-day expiry", () => {
    const { rawToken, tokenHash } = generateInviteToken();
    expect(INVITE_TOKEN_REGEX.test(rawToken)).toBe(true);
    expect(rawToken).toHaveLength(43);
    expect(/^[0-9a-f]{64}$/.test(tokenHash)).toBe(true);
    expect(tokenHash).toBe(hashInviteToken(rawToken));
    expect(tokenHash).not.toBe(rawToken);

    const now = new Date("2026-12-11T10:00:00.000Z");
    const expiry = computeInviteExpiryIso(now);
    expect(expiry).toBe(
      new Date(now.getTime() + INVITE_EXPIRY_DAYS * 86_400_000).toISOString()
    );
  });
});

describe("Staff permission matrix", () => {
  const actorId = "user-actor";
  const otherId = "user-other";
  const prop1 = "prop-1";
  const prop2 = "prop-2";

  it("allows /staff access only to owner, org_admin, and property_manager", () => {
    expect(canViewStaffPage("owner")).toBe(true);
    expect(canViewStaffPage("org_admin")).toBe(true);
    expect(canViewStaffPage("property_manager")).toBe(true);
    expect(canViewStaffPage("front_desk")).toBe(false);
    expect(canViewStaffPage("housekeeping")).toBe(false);
    expect(canViewStaffPage("accounting")).toBe(false);
  });

  it("enforces invite role & property scope per actor role", () => {
    expect(getInvitableRoles("owner")).toEqual([
      "owner",
      "org_admin",
      "property_manager",
      "front_desk",
      "housekeeping",
      "accounting",
    ]);
    expect(getInvitableRoles("org_admin")).toEqual([
      "org_admin",
      "property_manager",
      "front_desk",
      "housekeeping",
      "accounting",
    ]);
    expect(getInvitableRoles("property_manager")).toEqual([
      "property_manager",
      "front_desk",
      "housekeeping",
      "accounting",
    ]);
    expect(getInvitableRoles("front_desk")).toEqual([]);

    // owner vs org_admin inviting owner
    expect(canInviteRole("owner", [], "owner", null)).toBe(true);
    expect(canInviteRole("org_admin", [], "owner", null)).toBe(false);
    expect(canInviteRole("org_admin", [], "org_admin", null)).toBe(true);
    expect(canInviteRole("org_admin", [], "org_admin", prop1)).toBe(false);
    expect(canInviteRole("org_admin", [], "front_desk", null)).toBe(false);
    expect(canInviteRole("org_admin", [], "front_desk", prop1)).toBe(true);

    // property_manager scoped to prop1 only
    expect(canInviteRole("property_manager", [prop1], "front_desk", prop1)).toBe(true);
    expect(canInviteRole("property_manager", [prop1], "front_desk", prop2)).toBe(false);
    expect(canInviteRole("property_manager", [prop1], "org_admin", null)).toBe(false);
    expect(canInviteRole("property_manager", [prop1], "owner", null)).toBe(false);
  });

  it("blocks self-demotion/self-deactivation and keeps role edits strictly within scope", () => {
    // Nobody can edit or deactivate themselves
    expect(
      getEditableRolesForMember("owner", actorId, [], {
        user_id: actorId,
        role: "owner",
        property_id: null,
      })
    ).toEqual([]);
    expect(
      canToggleMemberActive("owner", actorId, [], {
        user_id: actorId,
        role: "owner",
        property_id: null,
      })
    ).toBe(false);
    expect(
      canToggleMemberActive("property_manager", actorId, [prop1], {
        user_id: actorId,
        role: "property_manager",
        property_id: prop1,
      })
    ).toBe(false);

    // Owner edits org-wide peer: owner <-> org_admin only (not property roles)
    expect(
      getEditableRolesForMember("owner", actorId, [], {
        user_id: otherId,
        role: "org_admin",
        property_id: null,
      })
    ).toEqual(["owner", "org_admin"]);
    expect(
      canChangeMemberRole(
        "owner",
        actorId,
        [],
        { user_id: otherId, role: "org_admin", property_id: null },
        "front_desk"
      )
    ).toBe(false);

    // Owner edits property member: only property-scoped roles
    expect(
      getEditableRolesForMember("owner", actorId, [], {
        user_id: otherId,
        role: "front_desk",
        property_id: prop1,
      })
    ).toEqual(["property_manager", "front_desk", "housekeeping", "accounting"]);
    expect(
      canChangeMemberRole(
        "owner",
        actorId,
        [],
        { user_id: otherId, role: "front_desk", property_id: prop1 },
        "org_admin"
      )
    ).toBe(false);

    // org_admin cannot touch owner or promote org_admin to owner, but can deactivate other org_admin
    expect(
      canChangeMemberRole(
        "org_admin",
        actorId,
        [],
        { user_id: otherId, role: "owner", property_id: null },
        "org_admin"
      )
    ).toBe(false);
    expect(
      canToggleMemberActive("org_admin", actorId, [], {
        user_id: otherId,
        role: "owner",
        property_id: null,
      })
    ).toBe(false);
    expect(
      canChangeMemberRole(
        "org_admin",
        actorId,
        [],
        { user_id: otherId, role: "org_admin", property_id: null },
        "owner"
      )
    ).toBe(false);
    expect(
      canToggleMemberActive("org_admin", actorId, [], {
        user_id: otherId,
        role: "org_admin",
        property_id: null,
      })
    ).toBe(true);

    // property_manager can manage prop1 members, not prop2 or org-wide members
    expect(
      canChangeMemberRole(
        "property_manager",
        actorId,
        [prop1],
        { user_id: otherId, role: "front_desk", property_id: prop1 },
        "accounting"
      )
    ).toBe(true);
    expect(
      canChangeMemberRole(
        "property_manager",
        actorId,
        [prop1],
        { user_id: otherId, role: "front_desk", property_id: prop2 },
        "accounting"
      )
    ).toBe(false);
    expect(
      canToggleMemberActive("property_manager", actorId, [prop1], {
        user_id: otherId,
        role: "org_admin",
        property_id: null,
      })
    ).toBe(false);
  });

  it("enforces invitation revocation permissions matching invites_delete", () => {
    expect(canRevokeInvitation("owner", [], { role: "owner", property_id: null })).toBe(true);
    expect(canRevokeInvitation("org_admin", [], { role: "owner", property_id: null })).toBe(false);
    expect(canRevokeInvitation("org_admin", [], { role: "org_admin", property_id: null })).toBe(true);
    expect(canRevokeInvitation("org_admin", [], { role: "front_desk", property_id: prop1 })).toBe(true);
    expect(canRevokeInvitation("property_manager", [prop1], { role: "front_desk", property_id: prop1 })).toBe(true);
    expect(canRevokeInvitation("property_manager", [prop1], { role: "front_desk", property_id: prop2 })).toBe(false);
    expect(canRevokeInvitation("property_manager", [prop1], { role: "org_admin", property_id: null })).toBe(false);
    expect(canRevokeInvitation("front_desk", [prop1], { role: "front_desk", property_id: prop1 })).toBe(false);
  });
});

describe("formatTimestampInTimezone", () => {
  it("formats UTC ISO timestamps in the property timezone (e.g. Asia/Kolkata)", () => {
    const formatted = formatTimestampInTimezone(
      "2026-12-11T08:30:00.000Z",
      "Asia/Kolkata"
    );
    expect(formatted).toContain("11 Dec 2026");
    expect(formatted).toMatch(/02:00\s*pm/i);
    expect(formatted).toMatch(/IST|GMT\+5:30/);

    const fallback = formatTimestampInTimezone(
      "2026-12-11T08:30:00.000Z",
      "Invalid/Zone"
    );
    expect(fallback).toContain("UTC");
  });
});
