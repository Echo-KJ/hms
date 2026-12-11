import crypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ResolvedTenant } from "@/lib/auth/membership";

class RedirectSignal extends Error {
  constructor(public readonly url: string) {
    super(`NEXT_REDIRECT:${url}`);
  }
}

const mockGetUser = vi.fn();
const mockExchangeCodeForSession = vi.fn();
const mockSignInWithPassword = vi.fn();
const mockSignUp = vi.fn();
const mockRpc = vi.fn();
const mockFrom = vi.fn();
const mockReadCookies = vi.fn();
const mockSetCookies = vi.fn();
const mockFetchTenant = vi.fn();
const mockRevalidatePath = vi.fn();

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new RedirectSignal(url);
  }),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ host: "localhost:3000" })),
}));

vi.mock("next/cache", () => ({
  revalidatePath: mockRevalidatePath,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: {
      getUser: mockGetUser,
      exchangeCodeForSession: mockExchangeCodeForSession,
      signInWithPassword: mockSignInWithPassword,
      signUp: mockSignUp,
    },
    rpc: mockRpc,
    from: mockFrom,
  })),
}));

vi.mock("@/lib/auth/cookies", () => ({
  readActiveTenantCookies: mockReadCookies,
  setActiveTenantCookies: mockSetCookies,
  clearActiveTenantCookies: vi.fn(),
}));

vi.mock("@/lib/auth/tenant-context", () => ({
  fetchResolvedTenantForUser: mockFetchTenant,
}));

const ORG_ID = "00000000-0000-4000-8000-000000000010";
const PROP_1_ID = "00000000-0000-4000-8000-000000000021";
const PROP_2_ID = "00000000-0000-4000-8000-000000000022";
const ACTOR_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_ID = "00000000-0000-4000-8000-000000000002";
const MEM_ID = "00000000-0000-4000-8000-000000000031";
const INV_ID = "00000000-0000-4000-8000-000000000041";

function makeTenant(role: ResolvedTenant["activeRole"]): ResolvedTenant {
  return {
    activeOrg: { id: ORG_ID, name: "Sunrise Hospitality", slug: "sunrise" },
    activeProperty: {
      id: PROP_1_ID,
      org_id: ORG_ID,
      name: "Sunrise Goa",
      code: "GOA",
      timezone: "Asia/Kolkata",
      currency_code: "INR",
      is_active: true,
    },
    activeRole: role,
    accessibleProperties: [
      {
        id: PROP_1_ID,
        org_id: ORG_ID,
        name: "Sunrise Goa",
        code: "GOA",
        timezone: "Asia/Kolkata",
        currency_code: "INR",
        is_active: true,
      },
      ...(role === "owner" || role === "org_admin"
        ? [
            {
              id: PROP_2_ID,
              org_id: ORG_ID,
              name: "Sunrise Jaipur",
              code: "JAI",
              timezone: "Asia/Kolkata",
              currency_code: "INR",
              is_active: true,
            },
          ]
        : []),
    ],
    availableOrgs: [{ id: ORG_ID, name: "Sunrise Hospitality", slug: "sunrise" }],
  };
}

function makeChain(result: unknown) {
  const promise = Promise.resolve(result);
  const chain: Record<string, unknown> = {
    select: vi.fn(() => chain),
    insert: vi.fn(() => chain),
    update: vi.fn(() => chain),
    delete: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    is: vi.fn(() => chain),
    maybeSingle: vi.fn(() => promise),
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
  };
  return chain;
}

describe("Staff & Invitation Server Actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({
      data: { user: { id: ACTOR_ID, email: "actor@hotel.in" } },
      error: null,
    });
    mockExchangeCodeForSession.mockResolvedValue({ error: null });
    mockReadCookies.mockResolvedValue({ orgId: ORG_ID, propertyId: PROP_1_ID });
    mockFetchTenant.mockResolvedValue(makeTenant("owner"));
  });

  it("createInvitationAction blocks forbidden roles (org_admin inviting owner) before touching invitations table", async () => {
    mockFetchTenant.mockResolvedValue(makeTenant("org_admin"));
    const memChain = makeChain({
      data: [{ property_id: null, role: "org_admin" }],
      error: null,
    });
    mockFrom.mockReturnValueOnce(memChain);

    const { createInvitationAction } = await import("@/app/staff/actions");
    const fd = new FormData();
    fd.set("email", "second.owner@hotel.in");
    fd.set("role", "owner");
    fd.set("propertyId", "");

    const res = await createInvitationAction({ status: "idle" }, fd);
    expect(res).toEqual({
      status: "error",
      message: "You do not have permission to invite that role or property scope.",
    });
    expect(mockFrom).toHaveBeenCalledTimes(1); // Only staff_memberships actor check
  });

  it("createInvitationAction returns duplicate error when an active pending invite exists or 23505 occurs", async () => {
    const memChain = makeChain({
      data: [{ property_id: null, role: "owner" }],
      error: null,
    });
    const pendingCheckChain = makeChain({
      data: [
        {
          id: INV_ID,
          email: "desk@hotel.in",
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        },
      ],
      error: null,
    });
    mockFrom.mockReturnValueOnce(memChain).mockReturnValueOnce(pendingCheckChain);

    const { createInvitationAction } = await import("@/app/staff/actions");
    const fd = new FormData();
    fd.set("email", "desk@hotel.in");
    fd.set("role", "front_desk");
    fd.set("propertyId", PROP_1_ID);

    const activeRes = await createInvitationAction({ status: "idle" }, fd);
    expect(activeRes).toEqual({
      status: "error",
      message: "A pending invitation for this email already exists. Revoke it first.",
    });

    // Simulate race condition hitting Postgres 23505 on insert
    const memChain2 = makeChain({
      data: [{ property_id: null, role: "owner" }],
      error: null,
    });
    const noPendingChain = makeChain({ data: [], error: null });
    const dupInsertChain = makeChain({
      error: { code: "23505", message: "duplicate key value violates unique constraint" },
    });
    mockFrom
      .mockReturnValueOnce(memChain2)
      .mockReturnValueOnce(noPendingChain)
      .mockReturnValueOnce(dupInsertChain);

    const raceRes = await createInvitationAction({ status: "idle" }, fd);
    expect(raceRes).toEqual({
      status: "error",
      message: "A pending invitation for this email already exists. Revoke it first.",
    });
  });

  it("createInvitationAction deletes an existing EXPIRED pending invite first, creates a new invite with SHA-256 hash only, and returns a single-use link", async () => {
    const memChain = makeChain({
      data: [{ property_id: null, role: "owner" }],
      error: null,
    });
    const expiredCheckChain = makeChain({
      data: [
        {
          id: INV_ID,
          email: "desk@hotel.in",
          expires_at: new Date(Date.now() - 60_000).toISOString(),
        },
      ],
      error: null,
    });
    const deleteExpiredChain = makeChain({ error: null });
    let insertedRow: Record<string, unknown> | null = null;
    const insertChain = {
      insert: vi.fn((payload: Record<string, unknown>) => {
        insertedRow = payload;
        return Promise.resolve({ error: null });
      }),
    };

    mockFrom
      .mockReturnValueOnce(memChain)
      .mockReturnValueOnce(expiredCheckChain)
      .mockReturnValueOnce(deleteExpiredChain)
      .mockReturnValueOnce(insertChain);

    const { createInvitationAction } = await import("@/app/staff/actions");
    const fd = new FormData();
    fd.set("email", "  Desk@Hotel.IN ");
    fd.set("role", "front_desk");
    fd.set("propertyId", PROP_1_ID);

    const res = await createInvitationAction({ status: "idle" }, fd);

    expect(deleteExpiredChain.delete).toHaveBeenCalledTimes(1);
    expect(deleteExpiredChain.eq).toHaveBeenCalledWith("id", INV_ID);
    expect(res.status).toBe("success");
    expect(res.inviteLink).toMatch(/^http:\/\/localhost:3000\/invite\/[A-Za-z0-9_-]{43}$/);

    const rawToken = res.inviteLink!.split("/invite/")[1];
    const expectedHash = crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
    expect(insertedRow).not.toBeNull();
    expect(insertedRow!.token_hash).toBe(expectedHash);
    expect(JSON.stringify(insertedRow)).not.toContain(rawToken);
    expect(insertedRow!.invited_by).toBe(ACTOR_ID);
    expect(insertedRow!.email).toBe("desk@hotel.in");
  });

  it("updateMemberRoleAction and toggleMemberActiveAction block self-demotion/self-deactivation before DB update", async () => {
    const selfMembership = {
      id: MEM_ID,
      org_id: ORG_ID,
      user_id: ACTOR_ID,
      property_id: null,
      role: "owner",
      is_active: true,
    };

    mockFrom
      .mockReturnValueOnce(makeChain({ data: [{ property_id: null, role: "owner" }], error: null }))
      .mockReturnValueOnce(makeChain({ data: selfMembership, error: null }));

    const { updateMemberRoleAction, toggleMemberActiveAction } = await import(
      "@/app/staff/actions"
    );

    const roleFd = new FormData();
    roleFd.set("membershipId", MEM_ID);
    roleFd.set("role", "org_admin");
    const roleRes = await updateMemberRoleAction({ status: "idle" }, roleFd);
    expect(roleRes).toEqual({
      status: "error",
      message: "You cannot change or demote your own role.",
    });
    expect(mockFrom).toHaveBeenCalledTimes(2); // Did not call .update()

    mockFrom
      .mockReturnValueOnce(makeChain({ data: [{ property_id: null, role: "owner" }], error: null }))
      .mockReturnValueOnce(makeChain({ data: selfMembership, error: null }));

    const activeFd = new FormData();
    activeFd.set("membershipId", MEM_ID);
    activeFd.set("nextIsActive", "false");
    const activeRes = await toggleMemberActiveAction({ status: "idle" }, activeFd);
    expect(activeRes).toEqual({
      status: "error",
      message: "You cannot deactivate or modify your own membership.",
    });
    expect(mockFrom).toHaveBeenCalledTimes(4);
  });

  it("updateMemberRoleAction enforces scope (blocks promoting property staff to org_admin) and maps last-owner trigger error", async () => {
    const propMembership = {
      id: MEM_ID,
      org_id: ORG_ID,
      user_id: OTHER_ID,
      property_id: PROP_1_ID,
      role: "front_desk",
      is_active: true,
    };

    mockFrom
      .mockReturnValueOnce(makeChain({ data: [{ property_id: null, role: "owner" }], error: null }))
      .mockReturnValueOnce(makeChain({ data: propMembership, error: null }));

    const { updateMemberRoleAction, toggleMemberActiveAction } = await import(
      "@/app/staff/actions"
    );

    const crossScopeFd = new FormData();
    crossScopeFd.set("membershipId", MEM_ID);
    crossScopeFd.set("role", "org_admin");
    const res = await updateMemberRoleAction({ status: "idle" }, crossScopeFd);
    expect(res).toEqual({
      status: "error",
      message: "You do not have permission to assign that role within this scope.",
    });

    // Last active owner DB trigger message mapping
    mockFrom
      .mockReturnValueOnce(makeChain({ data: [{ property_id: null, role: "owner" }], error: null }))
      .mockReturnValueOnce(
        makeChain({
          data: {
            id: MEM_ID,
            org_id: ORG_ID,
            user_id: OTHER_ID,
            property_id: null,
            role: "owner",
            is_active: true,
          },
          error: null,
        })
      )
      .mockReturnValueOnce(
        makeChain({
          error: {
            code: "P0001",
            message: "Cannot remove or demote the last active owner of organization",
          },
        })
      );

    const lastOwnerFd = new FormData();
    lastOwnerFd.set("membershipId", MEM_ID);
    lastOwnerFd.set("nextIsActive", "false");
    const lastOwnerRes = await toggleMemberActiveAction({ status: "idle" }, lastOwnerFd);
    expect(lastOwnerRes).toEqual({
      status: "error",
      message: "Cannot deactivate the last active organization owner.",
    });
  });

  it("acceptInvitationAction maps RPC errors and sets tenant cookies on acceptance", async () => {
    const validToken = "AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0";
    const { acceptInvitationAction } = await import("@/app/invite/[token]/actions");

    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { message: "Invitation email does not match signed-in user" },
    });
    const fd = new FormData();
    fd.set("token", validToken);
    const mismatchRes = await acceptInvitationAction({ status: "idle" }, fd);
    expect(mismatchRes).toEqual({
      status: "error",
      message:
        "This invitation belongs to a different email address than your signed-in account.",
    });

    mockRpc.mockResolvedValueOnce({
      data: [{ out_org_id: ORG_ID, out_property_id: PROP_1_ID }],
      error: null,
    });
    await expect(acceptInvitationAction({ status: "idle" }, fd)).rejects.toThrow(
      "NEXT_REDIRECT:/dashboard"
    );
    expect(mockSetCookies).toHaveBeenCalledWith(ORG_ID, PROP_1_ID);
    expect(mockRevalidatePath).toHaveBeenCalledWith("/dashboard");
    expect(mockRevalidatePath).toHaveBeenCalledWith("/staff");
  });

  it("callback route forwards valid /invite/[43-char] next param and ignores unsafe next params", async () => {
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/auth/callback/route");
    const validToken = "AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0";

    const resValid = await GET(
      new NextRequest(
        `http://localhost:3000/auth/callback?code=ok-code&next=${encodeURIComponent(
          `/invite/${validToken}`
        )}`
      )
    );
    expect(resValid.status).toBe(307);
    expect(resValid.headers.get("location")).toBe(
      `http://localhost:3000/invite/${validToken}`
    );

    mockFetchTenant.mockResolvedValueOnce(null);
    const resEvil = await GET(
      new NextRequest(
        "http://localhost:3000/auth/callback?code=ok-code&next=%2F%2Fevil.com"
      )
    );
    expect(resEvil.status).toBe(307);
    expect(resEvil.headers.get("location")).toBe("http://localhost:3000/onboarding");
  });

  it("maps 42501 DB errors plainly and preserves valid /invite/[43-char] next across sign-in and sign-up", async () => {
    mockFrom
      .mockReturnValueOnce(makeChain({ data: [{ property_id: null, role: "owner" }], error: null }))
      .mockReturnValueOnce(
        makeChain({
          data: {
            id: MEM_ID,
            org_id: ORG_ID,
            user_id: OTHER_ID,
            property_id: PROP_1_ID,
            role: "front_desk",
            is_active: true,
          },
          error: null,
        })
      )
      .mockReturnValueOnce(
        makeChain({
          error: {
            code: "42501",
            message: "new row violates row-level security policy",
          },
        })
      );

    const { updateMemberRoleAction } = await import("@/app/staff/actions");
    const roleFd = new FormData();
    roleFd.set("membershipId", MEM_ID);
    roleFd.set("role", "housekeeping");
    const rlsRes = await updateMemberRoleAction({ status: "idle" }, roleFd);
    expect(rlsRes).toEqual({
      status: "error",
      message: "You do not have permission to update this member's role.",
    });

    const { signInAction, signUpAction } = await import("@/app/auth/actions");
    const validToken = "AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0";

    mockSignInWithPassword.mockResolvedValueOnce({
      data: { user: { id: ACTOR_ID, email: "actor@hotel.in" } },
      error: null,
    });
    const signInInviteFd = new FormData();
    signInInviteFd.set("email", "actor@hotel.in");
    signInInviteFd.set("password", "Password1");
    signInInviteFd.set("next", `/invite/${validToken}`);
    await expect(signInAction({ status: "idle" }, signInInviteFd)).rejects.toThrow(
      `NEXT_REDIRECT:/invite/${validToken}`
    );

    mockSignInWithPassword.mockResolvedValueOnce({
      data: { user: { id: ACTOR_ID, email: "actor@hotel.in" } },
      error: null,
    });
    mockFetchTenant.mockResolvedValueOnce(null);
    const signInEvilFd = new FormData();
    signInEvilFd.set("email", "actor@hotel.in");
    signInEvilFd.set("password", "Password1");
    signInEvilFd.set("next", "//evil.com");
    await expect(signInAction({ status: "idle" }, signInEvilFd)).rejects.toThrow(
      "NEXT_REDIRECT:/onboarding"
    );

    mockSignUp.mockResolvedValueOnce({
      data: { user: { id: ACTOR_ID }, session: null },
      error: null,
    });
    const signUpInviteFd = new FormData();
    signUpInviteFd.set("fullName", "New Staff");
    signUpInviteFd.set("email", "new@hotel.in");
    signUpInviteFd.set("password", "Password1");
    signUpInviteFd.set("next", `/invite/${validToken}`);
    await signUpAction({ status: "idle" }, signUpInviteFd);
    expect(mockSignUp).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          emailRedirectTo: `http://localhost:3000/auth/callback?next=${encodeURIComponent(
            `/invite/${validToken}`
          )}`,
        }),
      })
    );
  });
});
