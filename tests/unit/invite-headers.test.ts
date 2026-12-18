import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetUser = vi.fn();

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(() => ({
    auth: {
      getUser: mockGetUser,
    },
  })),
}));

describe("/invite/* security headers & /staff proxy protection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
  });

  it("next.config headers() configures Referrer-Policy, Cache-Control, and X-Robots-Tag for /invite/:path*", async () => {
    const mod = await import("@/next.config");
    const headerRules = await mod.default.headers?.();
    expect(headerRules).toEqual([
      {
        source: "/invite/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "no-store" },
          { key: "X-Robots-Tag", value: "noindex" },
        ],
      },
    ]);
  });

  it("proxy sends Referrer-Policy: no-referrer, Cache-Control: no-store, and X-Robots-Tag: noindex on /invite/* and protects /staff", async () => {
    const { proxy } = await import("@/proxy");
    const validToken = "AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0";

    const inviteRes = await proxy(
      new NextRequest(`http://localhost:3000/invite/${validToken}`)
    );
    expect(inviteRes.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(inviteRes.headers.get("Cache-Control")).toBe("no-store");
    expect(inviteRes.headers.get("X-Robots-Tag")).toBe("noindex");

    const staffRes = await proxy(new NextRequest("http://localhost:3000/staff"));
    expect(staffRes.status).toBe(307);
    expect(staffRes.headers.get("location")).toBe(
      "http://localhost:3000/auth/sign-in?next=%2Fstaff"
    );

    const settingsRes = await proxy(new NextRequest("http://localhost:3000/settings"));
    expect(settingsRes.status).toBe(307);
    expect(settingsRes.headers.get("location")).toBe(
      "http://localhost:3000/auth/sign-in?next=%2Fsettings"
    );

    const auditRes = await proxy(new NextRequest("http://localhost:3000/audit-logs"));
    expect(auditRes.status).toBe(307);
    expect(auditRes.headers.get("location")).toBe(
      "http://localhost:3000/auth/sign-in?next=%2Faudit-logs"
    );

    // Authenticated user with valid /invite next preserves invite redirect
    mockGetUser.mockResolvedValueOnce({
      data: { user: { id: "u1", email: "user@hotel.in" } },
      error: null,
    });
    const signedInInviteNextRes = await proxy(
      new NextRequest(
        `http://localhost:3000/auth/sign-in?next=${encodeURIComponent(
          `/invite/${validToken}`
        )}`
      )
    );
    expect(signedInInviteNextRes.status).toBe(307);
    expect(signedInInviteNextRes.headers.get("location")).toBe(
      `http://localhost:3000/invite/${validToken}`
    );
    expect(signedInInviteNextRes.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(signedInInviteNextRes.headers.get("Cache-Control")).toBe("no-store");
    expect(signedInInviteNextRes.headers.get("X-Robots-Tag")).toBe("noindex");
  });

  it("proxy honors every sanitizeNextPath target for signed-in visitors and rejects unsafe next values", async () => {
    const { proxy } = await import("@/proxy");
    const validToken = "AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0";
    const resUuid = "12345678-1234-4123-8123-1234567890ab";

    for (const target of [
      "/reservations",
      "/reservations/register",
      `/reservations/${resUuid}`,
      "/rooms",
      "/settings",
      `/invite/${validToken}`,
    ]) {
      mockGetUser.mockResolvedValueOnce({
        data: { user: { id: "u1", email: "user@hotel.in" } },
        error: null,
      });
      const res = await proxy(
        new NextRequest(
          `http://localhost:3000/auth/sign-in?next=${encodeURIComponent(target)}`
        )
      );
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toBe(`http://localhost:3000${target}`);
    }

    for (const badTarget of ["//evil.com", "https://x.com", "/dashboard?x=1"]) {
      mockGetUser.mockResolvedValueOnce({
        data: { user: { id: "u1", email: "user@hotel.in" } },
        error: null,
      });
      const res = await proxy(
        new NextRequest(
          `http://localhost:3000/auth/sign-in?next=${encodeURIComponent(badTarget)}`
        )
      );
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toBe("http://localhost:3000/dashboard");
    }
  });
});
