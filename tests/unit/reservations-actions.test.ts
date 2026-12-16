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
const GUEST_ID = "00000000-0000-4000-8000-000000000031";
const ROOM_ID = "00000000-0000-4000-8000-000000000041";
const RES_ID = "00000000-0000-4000-8000-000000000051";

function makeTenant(role: ResolvedTenant["activeRole"]): ResolvedTenant {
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
    activeProperty: prop,
    activeRole: role,
    accessibleProperties: [prop],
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
    in: vi.fn(() => chain),
    ilike: vi.fn(() => chain),
    order: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    single: vi.fn(() => promise),
    maybeSingle: vi.fn(() => promise),
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
  };
  return chain;
}

describe("Phase 2b-1 Reservation Server Actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({
      data: { user: { id: ACTOR_ID, email: "fd@hotel.in" } },
      error: null,
    });
    mockReadCookies.mockResolvedValue({ orgId: ORG_ID, propertyId: PROP_ID });
    mockFetchTenant.mockResolvedValue(makeTenant("front_desk"));
  });

  it("refuses unauthenticated callers across all 7 reservation actions before touching DB or RPCs", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    const actions = await import("@/app/reservations/actions");
    const fd = new FormData();

    await expect(
      actions.findGuestsByMobileAction("9876543210")
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");
    await expect(
      actions.createGuestInlineAction({ status: "idle" }, fd)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");
    await expect(
      actions.fetchAvailableRoomsAction({
        arrivalDate: "2026-12-20",
        arrivalTime: "15:00",
        days: 1,
      })
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");
    await expect(
      actions.createReservationAction({ status: "idle" }, fd)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");
    await expect(
      actions.cancelReservationAction({ status: "idle" }, fd)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");
    await expect(
      actions.markNoShowAction({ status: "idle" }, fd)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");
    await expect(
      actions.updateReservationNotesAction({ status: "idle" }, fd)
    ).rejects.toThrow("NEXT_REDIRECT:/auth/sign-in");

    expect(mockFetchTenant).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("blocks accounting and housekeeping from mutating actions before touching Supabase", async () => {
    const actions = await import("@/app/reservations/actions");

    for (const role of ["accounting", "housekeeping"] as const) {
      mockFetchTenant.mockResolvedValue(makeTenant(role));

      const searchRes = await actions.findGuestsByMobileAction("9876543210");
      expect(searchRes.status).toBe("error");

      const guestRes = await actions.createGuestInlineAction(
        { status: "idle" },
        new FormData()
      );
      expect(guestRes.status).toBe("error");

      const availRes = await actions.fetchAvailableRoomsAction({
        arrivalDate: "2026-12-20",
        arrivalTime: "15:00",
        days: 1,
      });
      expect(availRes.status).toBe("error");

      const createRes = await actions.createReservationAction(
        { status: "idle" },
        new FormData()
      );
      expect(createRes.status).toBe("error");

      const cancelRes = await actions.cancelReservationAction(
        { status: "idle" },
        new FormData()
      );
      expect(cancelRes.status).toBe("error");

      const nsRes = await actions.markNoShowAction(
        { status: "idle" },
        new FormData()
      );
      expect(nsRes.status).toBe("error");

      const notesRes = await actions.updateReservationNotesAction(
        { status: "idle" },
        new FormData()
      );
      expect(notesRes.status).toBe("error");

      const checkInRes = await actions.checkInReservationAction(
        { status: "idle" },
        new FormData()
      );
      expect(checkInRes.status).toBe("error");

      const walkInRes = await actions.createWalkInAndCheckInAction(
        { status: "idle" },
        new FormData()
      );
      expect(walkInRes.status).toBe("error");

      const stayGuestsRes = await actions.updateStayGuestsAction(
        { status: "idle" },
        new FormData()
      );
      expect(stayGuestsRes.status).toBe("error");

      const checkOutRes = await actions.checkOutReservationAction(
        { status: "idle" },
        new FormData()
      );
      expect(checkOutRes.status).toBe("error");
    }

    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("createGuestInlineAction normalizes 10-digit Indian mobile to +91 and turns empty optional fields into NULL", async () => {
    let insertedGuestPayload: Record<string, unknown> | null = null;
    const guestChain = {
      insert: vi.fn((payload: Record<string, unknown>) => {
        insertedGuestPayload = payload;
        return guestChain;
      }),
      select: vi.fn(() => guestChain),
      single: vi.fn(() =>
        Promise.resolve({
          data: {
            id: GUEST_ID,
            full_name: "Meera Nair",
            mobile: "+919876543210",
            email: null,
            city: null,
            company_name: null,
          },
          error: null,
        })
      ),
    };
    mockFrom.mockReturnValueOnce(guestChain);

    const { createGuestInlineAction } = await import("@/app/reservations/actions");
    const fd = new FormData();
    fd.set("fullName", "  Meera Nair  ");
    fd.set("mobile", "9876543210");
    fd.set("email", "   ");
    fd.set("city", "");
    fd.set("companyName", "");
    fd.set("notes", "  ");

    const res = await createGuestInlineAction({ status: "idle" }, fd);
    expect(res.status).toBe("success");
    expect(insertedGuestPayload).toEqual({
      org_id: ORG_ID,
      property_id: PROP_ID,
      full_name: "Meera Nair",
      mobile: "+919876543210",
      email: null,
      city: null,
      company_name: null,
      notes: null,
    });
  });

  it("createReservationAction maps 23P01 to the plain conflict message and refreshes routes on success", async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "23P01", message: "excl_room_allocations_active" },
    });

    const { createReservationAction } = await import("@/app/reservations/actions");
    const fd = new FormData();
    fd.set("guestId", GUEST_ID);
    fd.set("bookingSource", "walk_in");
    fd.set("arrivalDate", "2026-12-20");
    fd.set("arrivalTime", "15:00");
    fd.set(
      "roomsJson",
      JSON.stringify([{ roomId: ROOM_ID, adults: 2, children: 0 }])
    );
    fd.set("days", "2");
    fd.set("idempotencyKey", "res-key-00000000-0000-4000-8000-000000000001");
    fd.set("specialRequests", "");
    fd.set("internalNotes", " ");

    const conflict = await createReservationAction({ status: "idle" }, fd);
    expect(conflict).toEqual({
      status: "error",
      message: "That room was just booked by someone else. Pick another.",
      conflict: true,
    });

    mockRpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "23505",
        message: "Idempotency key already used for a different reservation payload",
      },
    });
    const reusedKey = await createReservationAction({ status: "idle" }, fd);
    expect(reusedKey).toEqual({
      status: "error",
      message:
        "This booking may already be saved. Check the reservations list before trying again.",
      conflict: false,
    });

    mockRpc.mockResolvedValueOnce({
      data: [
        {
          out_reservation_id: RES_ID,
          out_reservation_code: "ABCD2345",
          out_status: "reserved",
          out_arrival_at: "2026-12-20T09:30:00.000Z",
          out_departure_at: "2026-12-22T09:30:00.000Z",
          out_was_replay: false,
        },
      ],
      error: null,
    });

    const ok = await createReservationAction({ status: "idle" }, fd);
    expect(ok).toEqual({
      status: "success",
      message: "Reservation ABCD2345 created.",
      reservationId: RES_ID,
      reservationCode: "ABCD2345",
      wasReplay: false,
    });
    expect(mockRpc).toHaveBeenLastCalledWith(
      "create_reservation",
      expect.objectContaining({
        _arrival_at: "2026-12-20T09:30:00.000Z",
        _special_requests: null,
        _internal_notes: null,
      })
    );
    expect(mockRevalidatePath).toHaveBeenCalledWith("/reservations");
    expect(mockRevalidatePath).toHaveBeenCalledWith(`/reservations/${RES_ID}`);
  });

  it("findGuestsByMobileAction escapes LIKE wildcards and never calls .or()", async () => {
    const chain = makeChain({ data: [], error: null });
    (chain as Record<string, unknown>).or = vi.fn();
    mockFrom.mockReturnValue(chain);

    const { findGuestsByMobileAction } = await import("@/app/reservations/actions");
    const res = await findGuestsByMobileAction("%987_65%");
    expect(res.status).toBe("success");
    expect((chain as { or: ReturnType<typeof vi.fn> }).or).not.toHaveBeenCalled();
    expect((chain as { ilike: ReturnType<typeof vi.fn> }).ilike).toHaveBeenCalledWith(
      "mobile",
      "%98765%"
    );
  });

  it("checkInReservationAction blocks non-manager override flags before calling RPC", async () => {
    const { checkInReservationAction } = await import(
      "@/app/reservations/actions"
    );
    const fd = new FormData();
    fd.set("reservationId", RES_ID);
    fd.set("idempotencyKey", "ci-key-00000000-0000-4000-8000-000000000001");
    fd.set("allowDirtyOverride", "true");
    fd.set("overrideReason", "Guest waiting");
    fd.set("roomAssignmentsJson", "[]");

    const res = await checkInReservationAction({ status: "idle" }, fd);
    expect(res.status).toBe("error");
    expect(res.message).toContain("Owner, Org Admin, or Property Manager");
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("checkInReservationAction calls check_in_reservation RPC, maps 23P01 conflict, and handles replay", async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "23P01",
        message: "Room is occupied by overdue stay RES12345",
      },
    });

    const { checkInReservationAction } = await import(
      "@/app/reservations/actions"
    );
    const fd = new FormData();
    fd.set("reservationId", RES_ID);
    fd.set("idempotencyKey", "ci-key-00000000-0000-4000-8000-000000000002");
    fd.set("primaryIdType", "aadhaar");
    fd.set("primaryIdLast4", "4821");
    fd.set(
      "roomAssignmentsJson",
      JSON.stringify([
        {
          reservationRoomId: "00000000-0000-4000-8000-000000000005",
          adults: 1,
          children: 0,
          stayGuests: [
            {
              fullName: "Meera Nair",
              guestKind: "adult",
              isPrimary: true,
              isActive: true,
              idType: "aadhaar",
              idLast4: "4821",
            },
          ],
        },
      ])
    );

    const conflict = await checkInReservationAction({ status: "idle" }, fd);
    expect(conflict.status).toBe("error");
    expect(conflict.conflict).toBe(true);

    mockRpc.mockResolvedValueOnce({
      data: [{ out_was_replay: true }],
      error: null,
    });
    const ok = await checkInReservationAction({ status: "idle" }, fd);
    expect(ok).toEqual({
      status: "success",
      message: "Check-in was already recorded.",
      reservationId: RES_ID,
      wasReplay: true,
    });
    expect(mockRpc).toHaveBeenLastCalledWith(
      "check_in_reservation",
      expect.objectContaining({
        _reservation_id: RES_ID,
        _primary_id_type: "aadhaar",
        _primary_id_last4: "4821",
      })
    );
    expect(mockRevalidatePath).toHaveBeenCalledWith("/rooms");
    expect(mockRevalidatePath).toHaveBeenCalledWith("/reservations/register");
  });

  it("createWalkInAndCheckInAction requires distinct keys and returns partialSuccess if Step 2 fails", async () => {
    const { createWalkInAndCheckInAction } = await import(
      "@/app/reservations/actions"
    );
    const fd = new FormData();
    fd.set("guestId", GUEST_ID);
    fd.set("bookingSource", "walk_in");
    fd.set("arrivalDate", "2026-12-20");
    fd.set("arrivalTime", "15:00");
    fd.set("days", "1");
    fd.set(
      "roomsJson",
      JSON.stringify([{ roomId: ROOM_ID, adults: 1, children: 0 }])
    );
    fd.set("idempotencyKey", "walk-key-00000000-0000-4000-8000-000000000001");
    fd.set(
      "checkinIdempotencyKey",
      "walk-key-00000000-0000-4000-8000-000000000001"
    );

    const dupKeyRes = await createWalkInAndCheckInAction({ status: "idle" }, fd);
    expect(dupKeyRes.status).toBe("error");
    expect(dupKeyRes.message).toContain("distinct check-in submission key");
    expect(mockRpc).not.toHaveBeenCalled();

    fd.set(
      "checkinIdempotencyKey",
      "walk-key-00000000-0000-4000-8000-000000000002"
    );
    mockRpc
      .mockResolvedValueOnce({
        data: [
          {
            out_reservation_id: RES_ID,
            out_reservation_code: "WALK2345",
          },
        ],
        error: null,
      })
      .mockResolvedValueOnce({
        data: null,
        error: { code: "P0001", message: "Primary guest ID required" },
      });

    const partial = await createWalkInAndCheckInAction({ status: "idle" }, fd);
    expect(partial.status).toBe("error");
    expect(partial.partialSuccess).toBe(true);
    expect(partial.reservationId).toBe(RES_ID);
    expect(partial.reservationCode).toBe("WALK2345");
    expect(partial.message).toContain("Reservation WALK2345 is saved");
  });

  it("updateStayGuestsAction preserves omitted ID keys and passes explicit null when clearing", async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: null });
    const { updateStayGuestsAction } = await import(
      "@/app/reservations/actions"
    );
    const fd = new FormData();
    fd.set("reservationId", RES_ID);
    fd.set("reservationRoomId", "00000000-0000-4000-8000-000000000005");
    fd.set(
      "guestsJson",
      JSON.stringify([
        {
          id: "00000000-0000-4000-8000-000000000006",
          fullName: "Meera Nair",
          guestKind: "adult",
          isActive: true,
        },
        {
          id: "00000000-0000-4000-8000-000000000007",
          fullName: "Ravi Nair",
          guestKind: "adult",
          isActive: true,
          idType: null,
          idLast4: null,
        },
      ])
    );

    const res = await updateStayGuestsAction({ status: "idle" }, fd);
    expect(res.status).toBe("success");
    expect(mockRpc).toHaveBeenCalledWith("update_stay_guests", {
      _reservation_room_id: "00000000-0000-4000-8000-000000000005",
      _guests: [
        {
          id: "00000000-0000-4000-8000-000000000006",
          full_name: "Meera Nair",
          guest_kind: "adult",
          is_active: true,
        },
        {
          id: "00000000-0000-4000-8000-000000000007",
          full_name: "Ravi Nair",
          guest_kind: "adult",
          is_active: true,
          id_type: null,
          id_last4: null,
        },
      ],
      _note: null,
    });
  });

  it("checkOutReservationAction calls check_out_reservation and reports overstay minutes", async () => {
    mockRpc.mockResolvedValueOnce({
      data: [{ out_overstay_minutes: 45, out_was_replay: false }],
      error: null,
    });

    const { checkOutReservationAction } = await import(
      "@/app/reservations/actions"
    );
    const fd = new FormData();
    fd.set("reservationId", RES_ID);
    fd.set("idempotencyKey", "co-key-00000000-0000-4000-8000-000000000001");

    const res = await checkOutReservationAction({ status: "idle" }, fd);
    expect(res).toEqual({
      status: "success",
      message:
        "Guest checked out. Rooms marked dirty for housekeeping. Overstay recorded: 45 min (billing comes in Phase 3).",
      reservationId: RES_ID,
      overstayMinutes: 45,
      wasReplay: false,
    });
    expect(mockRevalidatePath).toHaveBeenCalledWith("/rooms");
    expect(mockRevalidatePath).toHaveBeenCalledWith("/reservations/register");
  });
});
