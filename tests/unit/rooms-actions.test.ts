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
const PROP_ID = "00000000-0000-4000-8000-000000000021";
const ACTOR_ID = "00000000-0000-4000-8000-000000000001";
const ROOM_TYPE_ID = "00000000-0000-4000-8000-000000000031";
const ROOM_ID = "00000000-0000-4000-8000-000000000041";
const ALLOC_ID = "00000000-0000-4000-8000-000000000051";

function makeTenant(
  role: ResolvedTenant["activeRole"],
  hasActiveProp = true
): ResolvedTenant {
  const prop = {
    id: PROP_ID,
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
    order: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
  };
  return chain;
}

describe("Phase 2a Rooms Server Actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({
      data: { user: { id: ACTOR_ID, email: "actor@hotel.in" } },
      error: null,
    });
    mockReadCookies.mockResolvedValue({ orgId: ORG_ID, propertyId: PROP_ID });
    mockFetchTenant.mockResolvedValue(makeTenant("owner"));
  });

  it("refuses unauthenticated callers across all 11 room actions before touching Supabase tables or RPCs", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    const actions = await import("@/app/rooms/actions");
    const fd = new FormData();

    await expect(
      actions.createRoomTypeAction({ status: "idle" }, fd)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");
    await expect(
      actions.updateRoomTypeAction({ status: "idle" }, fd)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");
    await expect(
      actions.toggleRoomTypeActiveAction({ status: "idle" }, fd)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");
    await expect(
      actions.createRoomAction({ status: "idle" }, fd)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");
    await expect(
      actions.bulkCreateRoomsAction({ status: "idle" }, fd)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");
    await expect(
      actions.updateRoomAction({ status: "idle" }, fd)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");
    await expect(
      actions.toggleRoomActiveAction({ status: "idle" }, fd)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");
    await expect(
      actions.transitionRoomStatusAction({ status: "idle" }, fd)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");
    await expect(
      actions.createRoomBlockAction({ status: "idle" }, fd)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");
    await expect(
      actions.releaseRoomBlockAction({ status: "idle" }, fd)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");
    await expect(
      actions.fetchRoomStatusHistoryAction(ROOM_ID)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");

    expect(mockFetchTenant).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("createRoomTypeAction converts rupees to integer paise, sends NULL for blanks, and updateRoomTypeAction never sends code", async () => {
    const actorMemChain = makeChain({
      data: [{ property_id: null, role: "owner" }],
      error: null,
    });
    let insertPayload: Record<string, unknown> | null = null;
    const insertChain = {
      insert: vi.fn((payload: Record<string, unknown>) => {
        insertPayload = payload;
        return Promise.resolve({ error: null });
      }),
    };

    mockFrom.mockReturnValueOnce(actorMemChain).mockReturnValueOnce(insertChain);

    const { createRoomTypeAction, updateRoomTypeAction } = await import(
      "@/app/rooms/actions"
    );
    const createFd = new FormData();
    createFd.set("code", " dlx ");
    createFd.set("name", "Deluxe");
    createFd.set("description", "   ");
    createFd.set("baseOccupancy", "2");
    createFd.set("maxOccupancy", "3");
    createFd.set("maxAdults", "2");
    createFd.set("maxChildren", "1");
    createFd.set("baseRateRupees", "4500.50");
    createFd.set("extraAdultRateRupees", "1000");
    createFd.set("extraChildRateRupees", "500.25");
    createFd.set("amenities", JSON.stringify(["AC", "WiFi"]));

    const createRes = await createRoomTypeAction({ status: "idle" }, createFd);
    expect(createRes.status).toBe("success");
    expect(insertPayload).toEqual({
      org_id: ORG_ID,
      property_id: PROP_ID,
      code: "DLX",
      name: "Deluxe",
      description: null,
      base_occupancy: 2,
      max_occupancy: 3,
      max_adults: 2,
      max_children: 1,
      base_rate_paise: 450050,
      extra_adult_rate_paise: 100000,
      extra_child_rate_paise: 50025,
      amenities: ["AC", "WiFi"],
    });

    // updateRoomTypeAction never sends `code` even if tampered into FormData
    const actorMemChain2 = makeChain({
      data: [{ property_id: null, role: "owner" }],
      error: null,
    });
    let updatePayload: Record<string, unknown> | null = null;
    const updChain: Record<string, unknown> = {
      update: vi.fn((payload: Record<string, unknown>) => {
        updatePayload = payload;
        return updChain;
      }),
      eq: vi.fn(() => updChain),
      select: vi.fn(() => Promise.resolve({ data: [{ id: ROOM_TYPE_ID }], error: null })),
    };
    mockFrom.mockReturnValueOnce(actorMemChain2).mockReturnValueOnce(updChain);

    const updFd = new FormData();
    updFd.set("roomTypeId", ROOM_TYPE_ID);
    updFd.set("code", "TAMPERED");
    updFd.set("name", "Deluxe Updated");
    updFd.set("description", "");
    updFd.set("baseOccupancy", "2");
    updFd.set("maxOccupancy", "3");
    updFd.set("maxAdults", "2");
    updFd.set("maxChildren", "1");
    updFd.set("baseRateRupees", "5000");
    updFd.set("amenities", JSON.stringify(["AC"]));

    const updRes = await updateRoomTypeAction({ status: "idle" }, updFd);
    expect(updRes.status).toBe("success");
    expect(updatePayload).not.toBeNull();
    expect(updatePayload).not.toHaveProperty("code");
  });

  it("updateRoomAction never sends status, converts empty fields to NULL, and blocks non-managers", async () => {
    mockFetchTenant.mockResolvedValue(makeTenant("front_desk"));
    mockFrom.mockReturnValueOnce(
      makeChain({ data: [{ property_id: PROP_ID, role: "front_desk" }], error: null })
    );

    const { updateRoomAction } = await import("@/app/rooms/actions");
    const fd = new FormData();
    fd.set("roomId", ROOM_ID);
    fd.set("roomTypeId", ROOM_TYPE_ID);
    fd.set("roomNumber", "101");
    fd.set("floor", "");
    fd.set("wing", "");
    fd.set("notes", "");
    fd.set("status", "available");

    const denied = await updateRoomAction({ status: "idle" }, fd);
    expect(denied.status).toBe("error");
    expect(denied.message).toMatch(/permission/i);

    mockFetchTenant.mockResolvedValue(makeTenant("property_manager"));
    let updatePayload: Record<string, unknown> | null = null;
    const updChain: Record<string, unknown> = {
      update: vi.fn((payload: Record<string, unknown>) => {
        updatePayload = payload;
        return updChain;
      }),
      eq: vi.fn(() => updChain),
      select: vi.fn(() => Promise.resolve({ data: [{ id: ROOM_ID }], error: null })),
    };
    mockFrom
      .mockReturnValueOnce(
        makeChain({
          data: [{ property_id: PROP_ID, role: "property_manager" }],
          error: null,
        })
      )
      .mockReturnValueOnce(updChain);

    const ok = await updateRoomAction({ status: "idle" }, fd);
    expect(ok.status).toBe("success");
    expect(updatePayload).toEqual({
      room_type_id: ROOM_TYPE_ID,
      room_number: "101",
      floor: null,
      wing: null,
      notes: null,
    });
    expect(updatePayload).not.toHaveProperty("status");
  });

  it("transitionRoomStatusAction checks role graph, passes expected_status + note, and flags concurrent conflicts cleanly", async () => {
    const { transitionRoomStatusAction } = await import("@/app/rooms/actions");

    // Housekeeping cannot run cleaned -> inspected
    mockFetchTenant.mockResolvedValue(makeTenant("housekeeping"));
    mockFrom.mockReturnValueOnce(
      makeChain({ data: [{ property_id: PROP_ID, role: "housekeeping" }], error: null })
    );
    const badFd = new FormData();
    badFd.set("roomId", ROOM_ID);
    badFd.set("expectedStatus", "cleaned");
    badFd.set("toStatus", "inspected");
    badFd.set("note", "");

    const denied = await transitionRoomStatusAction({ status: "idle" }, badFd);
    expect(denied.status).toBe("error");
    expect(mockRpc).not.toHaveBeenCalled();

    // Concurrent conflict from RPC returns plain message + conflict: true
    mockFetchTenant.mockResolvedValue(makeTenant("housekeeping"));
    mockFrom.mockReturnValueOnce(
      makeChain({ data: [{ property_id: PROP_ID, role: "housekeeping" }], error: null })
    );
    mockRpc.mockResolvedValueOnce({
      error: {
        code: "P0001",
        message: "Room status changed concurrently: expected dirty, current status is cleaning",
      },
    });
    const okFd = new FormData();
    okFd.set("roomId", ROOM_ID);
    okFd.set("expectedStatus", "dirty");
    okFd.set("toStatus", "cleaning");
    okFd.set("note", "Morning shift");

    const conflictRes = await transitionRoomStatusAction({ status: "idle" }, okFd);
    expect(conflictRes).toEqual({
      status: "error",
      message: "Someone already changed this room, please reload.",
      conflict: true,
    });
    expect(mockRpc).toHaveBeenCalledWith("transition_room_status", {
      _room_id: ROOM_ID,
      _expected_status: "dirty",
      _to_status: "cleaning",
      _note: "Morning shift",
    });
  });

  it("createRoomBlockAction converts property timezone inputs to UTC ISO and maps 23P01 cleanly; releaseRoomBlockAction updates status only", async () => {
    const { createRoomBlockAction, releaseRoomBlockAction, bulkCreateRoomsAction } =
      await import("@/app/rooms/actions");

    let allocInsert: Record<string, unknown> | null = null;
    mockFrom
      .mockReturnValueOnce(
        makeChain({ data: [{ property_id: null, role: "owner" }], error: null })
      )
      .mockReturnValueOnce({
        insert: vi.fn((payload: Record<string, unknown>) => {
          allocInsert = payload;
          return Promise.resolve({
            error: { code: "23P01", message: "exclusion constraint violated" },
          });
        }),
      });

    const blkFd = new FormData();
    blkFd.set("roomId", ROOM_ID);
    blkFd.set("blockType", "out_of_order");
    blkFd.set("startsDate", "2026-12-20");
    blkFd.set("startsTime", "14:00");
    blkFd.set("endsDate", "2026-12-21");
    blkFd.set("endsTime", "11:00");
    blkFd.set("reason", "Pipe repair");

    const blkRes = await createRoomBlockAction({ status: "idle" }, blkFd);
    expect(blkRes).toEqual({
      status: "error",
      message: "This room already has an active block covering part of that time window.",
    });
    // 14:00 Asia/Kolkata (+05:30) = 08:30:00.000Z; 11:00 IST = 05:30:00.000Z
    expect(allocInsert).toEqual({
      org_id: ORG_ID,
      property_id: PROP_ID,
      room_id: ROOM_ID,
      kind: "block",
      block_type: "out_of_order",
      starts_at: "2026-12-20T08:30:00.000Z",
      ends_at: "2026-12-21T05:30:00.000Z",
      reason: "Pipe repair",
      status: "active",
    });

    // Release block
    let releasePayload: Record<string, unknown> | null = null;
    const relChain: Record<string, unknown> = {
      update: vi.fn((payload: Record<string, unknown>) => {
        releasePayload = payload;
        return relChain;
      }),
      eq: vi.fn(() => relChain),
      select: vi.fn(() => Promise.resolve({ data: [{ id: ALLOC_ID }], error: null })),
    };
    mockFrom
      .mockReturnValueOnce(
        makeChain({ data: [{ property_id: null, role: "owner" }], error: null })
      )
      .mockReturnValueOnce(relChain);

    const relFd = new FormData();
    relFd.set("allocationId", ALLOC_ID);
    relFd.set("releaseNote", "   ");
    const relRes = await releaseRoomBlockAction({ status: "idle" }, relFd);
    expect(relRes.status).toBe("success");
    expect(releasePayload).toEqual({
      status: "released",
      release_note: null,
    });

    // bulkCreateRoomsAction collision message preservation
    mockFrom.mockReturnValueOnce(
      makeChain({ data: [{ property_id: null, role: "owner" }], error: null })
    );
    mockRpc.mockResolvedValueOnce({
      error: { code: "23505", message: "Rooms already exist: 101, 102" },
    });
    const bulkFd = new FormData();
    bulkFd.set("roomTypeId", ROOM_TYPE_ID);
    bulkFd.set("floor", "1");
    bulkFd.set("prefix", "");
    bulkFd.set("startNumber", "101");
    bulkFd.set("endNumber", "105");
    bulkFd.set("padWidth", "0");
    bulkFd.set("wing", "");
    bulkFd.set("initialStatus", "dirty");

    const bulkRes = await bulkCreateRoomsAction({ status: "idle" }, bulkFd);
    expect(bulkRes.status).toBe("error");
    expect(bulkRes.message).toBe(
      "These room numbers already exist: 101, 102. No rooms were created."
    );
  });
});
