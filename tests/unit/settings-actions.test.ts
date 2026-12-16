import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ResolvedTenant } from "@/lib/auth/membership";

const mockGetUser = vi.fn();
const mockRpc = vi.fn();
const mockFrom = vi.fn();
const mockReadCookies = vi.fn();
const mockFetchTenant = vi.fn();
const mockRevalidatePath = vi.fn();

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));

vi.mock("next/cache", () => ({
  revalidatePath: mockRevalidatePath,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: {
      getUser: mockGetUser,
    },
    rpc: mockRpc,
    from: mockFrom,
  })),
}));

vi.mock("@/lib/auth/cookies", () => ({
  readActiveTenantCookies: mockReadCookies,
}));

vi.mock("@/lib/auth/tenant-context", () => ({
  fetchResolvedTenantForUser: mockFetchTenant,
}));

const ORG_ID = "00000000-0000-4000-8000-000000000010";
const PROP_1_ID = "00000000-0000-4000-8000-000000000021";
const ACTOR_ID = "00000000-0000-4000-8000-000000000001";

function makeTenant(
  role: ResolvedTenant["activeRole"],
  hasActiveProp = true
): ResolvedTenant {
  const prop = {
    id: PROP_1_ID,
    org_id: ORG_ID,
    name: "Sunrise Goa",
    code: "GOA",
    timezone: "Asia/Kolkata",
    currency_code: "INR",
    is_active: true,
  };
  return {
    activeOrg: { id: ORG_ID, name: "Sunrise Hospitality", slug: "sunrise" },
    activeProperty: hasActiveProp ? prop : null,
    activeRole: role,
    accessibleProperties: hasActiveProp ? [prop] : [],
    availableOrgs: [{ id: ORG_ID, name: "Sunrise Hospitality", slug: "sunrise" }],
  };
}

function makeChain(result: unknown) {
  const promise = Promise.resolve(result);
  const chain: Record<string, unknown> = {
    select: vi.fn(() => chain),
    insert: vi.fn(() => chain),
    update: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    maybeSingle: vi.fn(() => promise),
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
  };
  return chain;
}

describe("Settings Server Actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({
      data: { user: { id: ACTOR_ID, email: "actor@hotel.in" } },
      error: null,
    });
    mockReadCookies.mockResolvedValue({ orgId: ORG_ID, propertyId: PROP_1_ID });
    mockFetchTenant.mockResolvedValue(makeTenant("owner"));
  });

  it("updateHotelSettingsAction sends ONLY granted columns, converts empty fields to NULL, checks updated_at, and handles concurrency conflict", async () => {
    const actorMemChain = makeChain({
      data: [{ property_id: null, role: "owner" }],
      error: null,
    });

    let updatePayload: Record<string, unknown> | null = null;
    const eqCalls: Array<[string, unknown]> = [];
    const updateChain: Record<string, unknown> = {
      update: vi.fn((payload: Record<string, unknown>) => {
        updatePayload = payload;
        return updateChain;
      }),
      eq: vi.fn((col: string, val: unknown) => {
        eqCalls.push([col, val]);
        return updateChain;
      }),
      select: vi.fn(() => Promise.resolve({ data: [{ property_id: PROP_1_ID }], error: null })),
    };

    mockFrom.mockReturnValueOnce(actorMemChain).mockReturnValueOnce(updateChain);

    const { updateHotelSettingsAction } = await import("@/app/settings/actions");
    const ts = "2026-12-11T09:00:00.123456+00:00";
    const fd = new FormData();
    fd.set("legalName", "   ");
    fd.set("gstin", "");
    fd.set("checkInTime", "14:00");
    fd.set("checkOutTime", "");
    fd.set("cancellationCutoffHours", "");
    fd.set("invoicePrefix", " goa-inv ");
    fd.set("receiptPrefix", "");
    fd.set("dateFormat", "DD/MM/YYYY");
    fd.set("stayPolicy", "rolling_24h");
    fd.set("turnaroundMinutes", "30");
    fd.set("releaseRoomOnEarlyCheckout", "on");
    fd.set("expectedUpdatedAt", ts);

    const okRes = await updateHotelSettingsAction({ status: "idle" }, fd);
    expect(okRes).toEqual({ status: "success", message: "Hotel settings saved." });
    expect(updatePayload).toEqual({
      legal_name: null,
      gstin: null,
      check_in_time: "14:00",
      check_out_time: null,
      cancellation_cutoff_hours: null,
      invoice_prefix: "GOA-INV",
      receipt_prefix: null,
      date_format: "DD/MM/YYYY",
      stay_policy: "rolling_24h",
      turnaround_minutes: 30,
      release_room_on_early_checkout: true,
    });
    expect(eqCalls).toContainEqual(["updated_at", ts]);
    expect(mockRpc).not.toHaveBeenCalled();

    // Concurrency conflict when updated_at doesn't match (0 rows returned)
    const conflictMemChain = makeChain({
      data: [{ property_id: null, role: "owner" }],
      error: null,
    });
    const conflictUpdateChain = makeChain({ data: [], error: null });
    mockFrom
      .mockReturnValueOnce(conflictMemChain)
      .mockReturnValueOnce(conflictUpdateChain);

    const conflictRes = await updateHotelSettingsAction({ status: "idle" }, fd);
    expect(conflictRes).toEqual({
      status: "error",
      message:
        "Someone else changed this record since you loaded the page. Please reload and try again.",
    });
  });

  it("updateHotelSettingsAction handles a property with NO existing hotel_settings row by inserting", async () => {
    const actorMemChain = makeChain({
      data: [{ property_id: null, role: "owner" }],
      error: null,
    });
    const checkMissingChain = makeChain({ data: null, error: null });
    let insertedPayload: Record<string, unknown> | null = null;
    const insertChain = {
      insert: vi.fn((payload: Record<string, unknown>) => {
        insertedPayload = payload;
        return Promise.resolve({ error: null });
      }),
    };

    mockFrom
      .mockReturnValueOnce(actorMemChain)
      .mockReturnValueOnce(checkMissingChain)
      .mockReturnValueOnce(insertChain);

    const { updateHotelSettingsAction } = await import("@/app/settings/actions");
    const fd = new FormData();
    fd.set("legalName", "Sunrise Corp");
    fd.set("gstin", "");
    fd.set("checkInTime", "14:00");
    fd.set("checkOutTime", "11:00");
    fd.set("cancellationCutoffHours", "24");
    fd.set("invoicePrefix", "INV");
    fd.set("receiptPrefix", "RCP");
    fd.set("dateFormat", "DD/MM/YYYY");
    fd.set("expectedUpdatedAt", "");

    const res = await updateHotelSettingsAction({ status: "idle" }, fd);
    expect(res).toEqual({ status: "success", message: "Hotel settings saved." });
    expect(insertedPayload).toEqual({
      property_id: PROP_1_ID,
      org_id: ORG_ID,
      legal_name: "Sunrise Corp",
      gstin: null,
      check_in_time: "14:00",
      check_out_time: "11:00",
      cancellation_cutoff_hours: 24,
      invoice_prefix: "INV",
      receipt_prefix: "RCP",
      date_format: "DD/MM/YYYY",
      stay_policy: "rolling_24h",
      turnaround_minutes: 0,
      release_room_on_early_checkout: false,
    });
  });

  it("updatePropertyProfileAction sends ONLY granted profile columns and reports optimistic concurrency conflict", async () => {
    mockFetchTenant.mockResolvedValue(makeTenant("property_manager"));
    const pmMemChain = makeChain({
      data: [{ property_id: PROP_1_ID, role: "property_manager" }],
      error: null,
    });
    let propPayload: Record<string, unknown> | null = null;
    const propUpdateChain = {
      update: vi.fn((payload: Record<string, unknown>) => {
        propPayload = payload;
        return propUpdateChain;
      }),
      eq: vi.fn(() => propUpdateChain),
      select: vi.fn(() => Promise.resolve({ data: [], error: null })),
    };

    mockFrom.mockReturnValueOnce(pmMemChain).mockReturnValueOnce(propUpdateChain);

    const { updatePropertyProfileAction } = await import("@/app/settings/actions");
    const fd = new FormData();
    fd.set("name", "Sunrise Goa Beach");
    fd.set("addressLine1", "");
    fd.set("city", "Panaji");
    fd.set("state", "");
    fd.set("postalCode", "");
    fd.set("countryCode", "in");
    fd.set("phone", "  ");
    fd.set("email", "  Info@Sunrise.IN ");
    fd.set("expectedUpdatedAt", "2026-12-11T09:00:00.000000+00:00");

    const res = await updatePropertyProfileAction({ status: "idle" }, fd);
    expect(res).toEqual({
      status: "error",
      message:
        "Someone else changed this record since you loaded the page. Please reload and try again.",
    });
    expect(propPayload).toEqual({
      name: "Sunrise Goa Beach",
      address_line1: null,
      city: "Panaji",
      state: null,
      postal_code: null,
      country_code: "IN",
      phone: null,
      email: "info@sunrise.in",
    });
  });

  it("togglePropertyActiveAction blocks property_manager before DB update and maps last-active-property error for owner", async () => {
    mockFetchTenant.mockResolvedValue(makeTenant("property_manager"));
    mockFrom.mockReturnValueOnce(
      makeChain({
        data: [{ property_id: PROP_1_ID, role: "property_manager" }],
        error: null,
      })
    );

    const { togglePropertyActiveAction } = await import("@/app/settings/actions");
    const fd = new FormData();
    fd.set("propertyId", PROP_1_ID);
    fd.set("nextIsActive", "false");
    fd.set("expectedUpdatedAt", "2026-12-11T09:00:00Z");

    const pmRes = await togglePropertyActiveAction({ status: "idle" }, fd);
    expect(pmRes).toEqual({
      status: "error",
      message:
        "Only an organization owner or org_admin can activate or deactivate a property.",
    });
    expect(mockFrom).toHaveBeenCalledTimes(1); // actor role check only; no properties update

    // Owner hitting last active property guard
    mockFetchTenant.mockResolvedValue(makeTenant("owner"));
    mockFrom
      .mockReturnValueOnce(
        makeChain({
          data: [{ property_id: null, role: "owner" }],
          error: null,
        })
      )
      .mockReturnValueOnce(
        makeChain({
          data: null,
          error: {
            code: "P0001",
            message: "Cannot deactivate the last active property of an organization",
          },
        })
      );

    const ownerRes = await togglePropertyActiveAction({ status: "idle" }, fd);
    expect(ownerRes).toEqual({
      status: "error",
      message: "Cannot deactivate the last active property of your organization.",
    });
  });
});
