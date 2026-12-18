import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

class RedirectSignal extends Error {
  constructor(public readonly url: string) {
    super(`NEXT_REDIRECT:${url}`);
  }
}

const mockGetUser = vi.fn();
const mockUpdateUser = vi.fn();
const mockSignOut = vi.fn();
const mockSignUp = vi.fn();
const mockSignInWithPassword = vi.fn();
const mockResetPasswordForEmail = vi.fn();
const mockResend = vi.fn();
const mockExchangeCodeForSession = vi.fn();
const mockVerifyOtp = vi.fn();
const mockRpc = vi.fn();
const mockFrom = vi.fn();

const mockSetCookies = vi.fn();
const mockClearCookies = vi.fn();
const mockReadCookies = vi.fn();
const mockFetchTenant = vi.fn();

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new RedirectSignal(url);
  }),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ host: "localhost:3000" })),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  io: vi.fn(async () => undefined),
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: {
      getUser: mockGetUser,
      updateUser: mockUpdateUser,
      signOut: mockSignOut,
      signUp: mockSignUp,
      signInWithPassword: mockSignInWithPassword,
      resetPasswordForEmail: mockResetPasswordForEmail,
      resend: mockResend,
      exchangeCodeForSession: mockExchangeCodeForSession,
      verifyOtp: mockVerifyOtp,
    },
    rpc: mockRpc,
    from: mockFrom,
  })),
}));

vi.mock("@/lib/auth/cookies", () => ({
  setActiveTenantCookies: mockSetCookies,
  clearActiveTenantCookies: mockClearCookies,
  readActiveTenantCookies: mockReadCookies,
}));

vi.mock("@/lib/auth/tenant-context", () => ({
  fetchResolvedTenantForUser: mockFetchTenant,
}));

describe("Server Actions & Route Handlers without a session", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    mockReadCookies.mockResolvedValue({ orgId: null, propertyId: null });
    mockSignOut.mockResolvedValue({ error: null });
  });

  it("createOrganizationAction rejects anonymous caller before calling RPC or setting cookies", async () => {
    const { createOrganizationAction } = await import("@/app/onboarding/actions");
    const fd = new FormData();
    fd.set("orgName", "Test Hotel");
    fd.set("orgSlug", "test-hotel");
    fd.set("propertyName", "Test Prop");
    fd.set("propertyCode", "TP1");
    fd.set("timezone", "Asia/Kolkata");
    fd.set("currencyCode", "INR");

    await expect(
      createOrganizationAction({ status: "idle" }, fd)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");

    expect(mockGetUser).toHaveBeenCalledTimes(1);
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockSetCookies).not.toHaveBeenCalled();
  });

  it("switchTenantAction rejects anonymous caller before reading memberships or setting cookies", async () => {
    const { switchTenantAction } = await import("@/app/dashboard/actions");
    const fd = new FormData();
    fd.set("orgId", "00000000-0000-4000-8000-000000000001");
    fd.set("propertyId", "00000000-0000-4000-8000-000000000002");

    await expect(switchTenantAction(fd)).rejects.toThrow(
      "NEXT_REDIRECT:/auth/sign-in"
    );

    expect(mockGetUser).toHaveBeenCalledTimes(1);
    expect(mockFetchTenant).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockSetCookies).not.toHaveBeenCalled();
  });

  it("resetPasswordAction rejects anonymous caller without calling updateUser", async () => {
    const { resetPasswordAction } = await import("@/app/auth/actions");
    const fd = new FormData();
    fd.set("password", "NewPassword1");
    fd.set("confirmPassword", "NewPassword1");

    const result = await resetPasswordAction({ status: "idle" }, fd);

    expect(mockGetUser).toHaveBeenCalledTimes(1);
    expect(mockUpdateUser).not.toHaveBeenCalled();
    expect(mockSetCookies).not.toHaveBeenCalled();
    expect(result).toEqual({
      status: "error",
      message:
        "Your reset session is missing or expired. Please request a new password reset link.",
    });
  });

  it("signOutAction clears cookies and redirects cleanly when already signed out", async () => {
    const { signOutAction } = await import("@/app/auth/actions");
    mockSignOut.mockResolvedValueOnce({
      error: { message: "Auth session missing!" },
    });

    await expect(signOutAction()).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");

    expect(mockSignOut).toHaveBeenCalled();
    expect(mockClearCookies).toHaveBeenCalledTimes(1);
  });

  it("signInAction rejects invalid credentials and returns no tenant data", async () => {
    const { signInAction } = await import("@/app/auth/actions");
    mockSignInWithPassword.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { message: "Invalid login credentials" },
    });

    const fd = new FormData();
    fd.set("email", "anon@example.com");
    fd.set("password", "WrongPassword1");

    const result = await signInAction({ status: "idle" }, fd);

    expect(result).toEqual({
      status: "error",
      message: "Invalid login credentials",
    });
    expect(mockFetchTenant).not.toHaveBeenCalled();
    expect(mockSetCookies).not.toHaveBeenCalled();
  });

  it("signUpAction, forgotPasswordAction, and resendConfirmationAction refuse invalid payloads via Zod without touching Supabase", async () => {
    const { signUpAction, forgotPasswordAction, resendConfirmationAction } =
      await import("@/app/auth/actions");

    const badFd = new FormData();
    badFd.set("fullName", "A");
    badFd.set("email", "not-an-email");
    badFd.set("password", "123");

    const r1 = await signUpAction({ status: "idle" }, badFd);
    expect(r1.status).toBe("error");
    expect(mockSignUp).not.toHaveBeenCalled();

    const r2 = await forgotPasswordAction({ status: "idle" }, badFd);
    expect(r2.status).toBe("error");
    expect(mockResetPasswordForEmail).not.toHaveBeenCalled();

    const r3 = await resendConfirmationAction({ status: "idle" }, badFd);
    expect(r3.status).toBe("error");
    expect(mockResend).not.toHaveBeenCalled();
  });

  it("GET /auth/callback refuses anonymous request without token and returns no tenant data", async () => {
    const { GET } = await import("@/app/auth/callback/route");

    const resNoToken = await GET(
      new NextRequest("http://localhost:3000/auth/callback")
    );
    expect(resNoToken.status).toBe(307);
    expect(resNoToken.headers.get("location")).toBe(
      "http://localhost:3000/auth/sign-in?error=Missing+confirmation+token."
    );
    expect(mockFetchTenant).not.toHaveBeenCalled();
    expect(mockSetCookies).not.toHaveBeenCalled();

    // Even if code exchange yields no user, redirects to sign-in with no data
    mockExchangeCodeForSession.mockResolvedValueOnce({ error: null });
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    const resNoUser = await GET(
      new NextRequest("http://localhost:3000/auth/callback?code=stale-code")
    );
    expect(resNoUser.status).toBe(307);
    expect(resNoUser.headers.get("location")).toBe(
      "http://localhost:3000/auth/sign-in"
    );
    expect(mockFetchTenant).not.toHaveBeenCalled();
  });

  it("all /staff and /invite Server Actions refuse anonymous callers before touching DB or cookies", async () => {
    const {
      createInvitationAction,
      updateMemberRoleAction,
      toggleMemberActiveAction,
      revokeInvitationAction,
    } = await import("@/app/staff/actions");
    const { acceptInvitationAction } = await import(
      "@/app/invite/[token]/actions"
    );

    const fdCreate = new FormData();
    fdCreate.set("email", "staff@hotel.in");
    fdCreate.set("role", "front_desk");
    fdCreate.set("propertyId", "00000000-0000-4000-8000-000000000002");
    await expect(
      createInvitationAction({ status: "idle" }, fdCreate)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");

    const fdRole = new FormData();
    fdRole.set("membershipId", "00000000-0000-4000-8000-000000000003");
    fdRole.set("role", "housekeeping");
    await expect(
      updateMemberRoleAction({ status: "idle" }, fdRole)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");

    const fdToggle = new FormData();
    fdToggle.set("membershipId", "00000000-0000-4000-8000-000000000003");
    fdToggle.set("nextIsActive", "false");
    await expect(
      toggleMemberActiveAction({ status: "idle" }, fdToggle)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");

    const fdRevoke = new FormData();
    fdRevoke.set("invitationId", "00000000-0000-4000-8000-000000000004");
    await expect(
      revokeInvitationAction({ status: "idle" }, fdRevoke)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");

    const validToken = "AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0";
    const fdAccept = new FormData();
    fdAccept.set("token", validToken);
    await expect(
      acceptInvitationAction({ status: "idle" }, fdAccept)
    ).rejects.toThrow(
      `NEXT_REDIRECT:/auth/sign-in?next=${encodeURIComponent(`/invite/${validToken}`)}`
    );

    expect(mockGetUser).toHaveBeenCalledTimes(5);
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockFetchTenant).not.toHaveBeenCalled();
    expect(mockSetCookies).not.toHaveBeenCalled();
  });

  it("all /settings Server Actions refuse anonymous callers before touching DB or cookies", async () => {
    const {
      updateHotelSettingsAction,
      updatePropertyProfileAction,
      togglePropertyActiveAction,
    } = await import("@/app/settings/actions");

    const fdSettings = new FormData();
    fdSettings.set("legalName", "Sunrise Ltd");
    fdSettings.set("gstin", "");
    fdSettings.set("checkInTime", "14:00");
    fdSettings.set("checkOutTime", "11:00");
    fdSettings.set("cancellationCutoffHours", "24");
    fdSettings.set("invoicePrefix", "INV");
    fdSettings.set("receiptPrefix", "RCP");
    fdSettings.set("dateFormat", "DD/MM/YYYY");
    fdSettings.set("expectedUpdatedAt", "2026-12-11T10:00:00Z");

    await expect(
      updateHotelSettingsAction({ status: "idle" }, fdSettings)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");

    const fdProp = new FormData();
    fdProp.set("name", "Sunrise Goa");
    fdProp.set("expectedUpdatedAt", "2026-12-11T10:00:00Z");

    await expect(
      updatePropertyProfileAction({ status: "idle" }, fdProp)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");

    const fdToggle = new FormData();
    fdToggle.set("propertyId", "00000000-0000-4000-8000-000000000002");
    fdToggle.set("nextIsActive", "false");
    fdToggle.set("expectedUpdatedAt", "2026-12-11T10:00:00Z");

    await expect(
      togglePropertyActiveAction({ status: "idle" }, fdToggle)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");

    expect(mockGetUser).toHaveBeenCalledTimes(3);
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockFetchTenant).not.toHaveBeenCalled();
    expect(mockSetCookies).not.toHaveBeenCalled();
  });

  it("signInAction and signUpAction honor every sanitizeNextPath target and reject unsafe next values", async () => {
    const { signInAction, signUpAction } = await import("@/app/auth/actions");
    const validToken = "AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0";
    const resUuid = "12345678-1234-4123-8123-1234567890ab";

    const fakeTenant = {
      activeOrg: { id: "org-1", name: "Sample Hotel", slug: "sample" },
      activeProperty: {
        id: "prop-1",
        org_id: "org-1",
        name: "Main",
        code: "M1",
        timezone: "Asia/Kolkata",
        currency_code: "INR",
        is_active: true,
      },
      activeRole: "owner",
      accessibleProperties: [],
      availableOrgs: [],
    };

    const allowedTargets = [
      "/reservations",
      "/reservations/register",
      `/reservations/${resUuid}`,
      "/rooms",
      "/settings",
      `/invite/${validToken}`,
    ];

    mockFetchTenant.mockResolvedValue(fakeTenant);

    for (const target of allowedTargets) {
      mockSignInWithPassword.mockResolvedValueOnce({
        data: { user: { id: "u1", email: "owner@hotel.in" }, session: {} },
        error: null,
      });

      const fdIn = new FormData();
      fdIn.set("email", "owner@hotel.in");
      fdIn.set("password", "ValidPassword1");
      fdIn.set("next", target);

      await expect(signInAction({ status: "idle" }, fdIn)).rejects.toThrow(
        `NEXT_REDIRECT:${target}`
      );

      mockSignUp.mockResolvedValueOnce({
        data: {
          user: {
            id: "u1",
            email: "owner@hotel.in",
            email_confirmed_at: "2026-12-18T00:00:00Z",
          },
          session: {},
        },
        error: null,
      });

      const fdUp = new FormData();
      fdUp.set("fullName", "Owner");
      fdUp.set("email", "owner@hotel.in");
      fdUp.set("password", "ValidPassword1");
      fdUp.set("next", target);

      await expect(signUpAction({ status: "idle" }, fdUp)).rejects.toThrow(
        `NEXT_REDIRECT:${target}`
      );
    }

    for (const badTarget of [
      "//evil.com",
      "https://x.com",
      "/dashboard?x=1",
    ]) {
      mockSignInWithPassword.mockResolvedValueOnce({
        data: { user: { id: "u1", email: "owner@hotel.in" }, session: {} },
        error: null,
      });

      const fdBadIn = new FormData();
      fdBadIn.set("email", "owner@hotel.in");
      fdBadIn.set("password", "ValidPassword1");
      fdBadIn.set("next", badTarget);

      await expect(signInAction({ status: "idle" }, fdBadIn)).rejects.toThrow(
        "NEXT_REDIRECT:/dashboard"
      );

      mockSignUp.mockResolvedValueOnce({
        data: {
          user: {
            id: "u1",
            email: "owner@hotel.in",
            email_confirmed_at: "2026-12-18T00:00:00Z",
          },
          session: {},
        },
        error: null,
      });

      const fdBadUp = new FormData();
      fdBadUp.set("fullName", "Owner");
      fdBadUp.set("email", "owner@hotel.in");
      fdBadUp.set("password", "ValidPassword1");
      fdBadUp.set("next", badTarget);

      await expect(signUpAction({ status: "idle" }, fdBadUp)).rejects.toThrow(
        "NEXT_REDIRECT:/dashboard"
      );
    }
  });
});
