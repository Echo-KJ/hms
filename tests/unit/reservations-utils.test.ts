import { describe, expect, it } from "vitest";
import { sanitizeNextPath } from "@/lib/auth/next-path";
import {
  buildAvailabilityDateWindow,
  buildRoomAvailabilityRowCells,
} from "@/lib/reservations/availability";
import {
  formatDateTime12hInZone,
  getDayRangeUtcIsoInZone,
} from "@/lib/reservations/dates";
import { mapReservationDbError } from "@/lib/reservations/errors";
import {
  buildReservationSearchPlan,
  escapeLikeWildcards,
  normalizeIndianMobile,
} from "@/lib/reservations/search";
import { extractActiveRoomBlocks } from "@/lib/rooms/blocks";

const VALID_UUID = "12345678-1234-4123-8123-1234567890ab";

describe("Phase 2b-1 Utility, Search, Availability & Security Checks", () => {
  it("allows reservation routes in sanitizeNextPath with exact UUID validation and blocks tricks", () => {
    expect(sanitizeNextPath("/reservations")).toBe("/reservations");
    expect(sanitizeNextPath("/reservations/new")).toBe("/reservations/new");
    expect(sanitizeNextPath("/reservations/availability")).toBe(
      "/reservations/availability"
    );
    expect(sanitizeNextPath(`/reservations/${VALID_UUID}`)).toBe(
      `/reservations/${VALID_UUID}`
    );

    expect(sanitizeNextPath("/reservations/not-a-uuid")).toBeNull();
    expect(sanitizeNextPath(`/reservations/${VALID_UUID}/extra`)).toBeNull();
    expect(sanitizeNextPath(`/reservations/${VALID_UUID}?x=1`)).toBeNull();
    expect(sanitizeNextPath("/reservations/new?roomId=1")).toBeNull();
    expect(sanitizeNextPath("//evil.com/reservations")).toBeNull();
  });

  it("escapes % and _ wildcards cleanly in LIKE patterns and builds parameterized search plans", () => {
    expect(escapeLikeWildcards("100%_test\\name")).toBe(
      "100\\%\\_test\\\\name"
    );

    const plan = buildReservationSearchPlan("  ravi_50% ");
    expect(plan.nameLikePattern).toBe("%ravi\\_50\\%%");
    expect(plan.codeLikePattern).toBe("%RAVI50%");

    // Injected filter syntax characters stay literal in patterns rather than forming OR expressions
    const inj = buildReservationSearchPlan("test,status.eq.cancelled");
    expect(inj.nameLikePattern).toBe("%test,status.eq.cancelled%");
  });

  it("normalizes 10-digit Indian mobile numbers to +91 and strips spaces/dashes while supporting lookup variants", () => {
    expect(normalizeIndianMobile("9876543210").normalized).toBe(
      "+919876543210"
    );
    expect(normalizeIndianMobile("09876543210").normalized).toBe(
      "+919876543210"
    );
    expect(normalizeIndianMobile("91 98765-43210").normalized).toBe(
      "+919876543210"
    );
    expect(normalizeIndianMobile("+919876543210").lookupVariants).toContain(
      "9876543210"
    );
    expect(normalizeIndianMobile("+44 7700-900077")).toMatchObject({
      normalized: "+447700900077",
      isValid: true,
    });
    expect(normalizeIndianMobile("9198765432")).toMatchObject({
      normalized: "+919198765432",
      isValid: true,
    });
    expect(normalizeIndianMobile("5876543210").isValid).toBe(false);
    expect(normalizeIndianMobile("98765abc10").isValid).toBe(false);

    // Partial numbers (last 4 digits) and names stay text searches with no error
    const partialPlan = buildReservationSearchPlan("4321");
    expect(partialPlan.mobileLikePattern).toBe("%4321%");
    expect(partialPlan.nameLikePattern).toBe("%4321%");

    const namePlan = buildReservationSearchPlan("Guest A");
    expect(namePlan.nameLikePattern).toBe("%Guest A%");
    expect(namePlan.mobileLikePattern).toBeNull();
  });

  it("formats timestamps in 12-hour property timezone and computes IST day boundaries cleanly", () => {
    const label = formatDateTime12hInZone(
      "2026-12-20T09:30:00.000Z",
      "Asia/Kolkata"
    );
    expect(label).toMatch(/3:00\s*PM/i);
    expect(label).toContain("IST");

    const range = getDayRangeUtcIsoInZone("2026-12-20", "Asia/Kolkata");
    expect(range.startIso).toBe("2026-12-19T18:30:00.000Z");
    expect(range.endIso).toBe("2026-12-20T18:30:00.000Z");
  });

  it("ensures reservation stays (kind = 'stay') NEVER appear in /rooms active block badges", () => {
    const blocks = extractActiveRoomBlocks([
      {
        id: "alloc-stay-1",
        room_id: "room-101",
        kind: "stay",
        block_type: null,
        starts_at: "2026-12-20T09:30:00Z",
        ends_at: "2026-12-21T09:30:00Z",
        reason: null,
        status: "active",
      },
      {
        id: "alloc-stay-disguised",
        room_id: "room-102",
        kind: "stay",
        block_type: "out_of_order",
        starts_at: "2026-12-20T09:30:00Z",
        ends_at: "2026-12-21T09:30:00Z",
        reason: "Stay",
        status: "active",
      },
      {
        id: "alloc-block-real",
        room_id: "room-103",
        kind: "block",
        block_type: "out_of_service",
        starts_at: "2026-12-20T09:30:00Z",
        ends_at: "2026-12-21T09:30:00Z",
        reason: "AC repair",
        status: "active",
      },
    ]);

    expect(blocks).toHaveLength(1);
    expect(blocks[0].id).toBe("alloc-block-real");
    expect(blocks[0].roomId).toBe("room-103");
    expect(blocks[0].blockType).toBe("out_of_service");
  });

  it("builds 7/14-day availability windows and maps cells to Free / Reserved / Blocked accurately", () => {
    const win = buildAvailabilityDateWindow("2026-12-20", 7, "Asia/Kolkata");
    expect(win.dateKeys).toHaveLength(7);
    expect(win.dateKeys[0]).toBe("2026-12-20");
    expect(win.dateKeys[6]).toBe("2026-12-26");

    const metaMap = new Map([
      [
        "res-1",
        {
          id: "res-1",
          reservationCode: "ABCD2345",
          guestName: "Asha Rao",
          status: "reserved",
        },
      ],
    ]);

    const cells = buildRoomAvailabilityRowCells(
      win.dateKeys,
      "Asia/Kolkata",
      [
        {
          id: "a1",
          room_id: "r1",
          kind: "stay",
          block_type: null,
          reservation_id: "res-1",
          starts_at: "2026-12-20T09:30:00.000Z", // Dec 20 3:00 PM IST -> Dec 21 3:00 PM IST
          ends_at: "2026-12-21T09:30:00.000Z",
          reason: null,
          status: "active",
        },
        {
          id: "b1",
          room_id: "r1",
          kind: "block",
          block_type: "out_of_order",
          reservation_id: null,
          starts_at: "2026-12-23T00:00:00.000Z",
          ends_at: "2026-12-23T18:00:00.000Z", // Entirely within Dec 23 IST
          reason: "Paint",
          status: "active",
        },
      ],
      metaMap
    );

    expect(cells[0].kind).toBe("reserved"); // Dec 20
    expect(cells[1].kind).toBe("reserved"); // Dec 21
    expect(cells[2].kind).toBe("free"); // Dec 22
    expect(cells[3].kind).toBe("blocked"); // Dec 23
    expect(cells[4].kind).toBe("free"); // Dec 24
  });

  it("maps PostgreSQL reservation error codes into plain user-friendly messages", () => {
    expect(mapReservationDbError({ code: "23P01" }, "fallback")).toBe(
      "That room was just booked by someone else. Pick another."
    );
    expect(
      mapReservationDbError(
        {
          code: "23505",
          message: "Idempotency key already used for a different reservation payload",
        },
        "fallback"
      )
    ).toBe(
      "This booking may already be saved. Check the reservations list before trying again."
    );
    expect(
      mapReservationDbError(
        { message: "Guest count (4 adults) exceeds capacity of room 101" },
        "fallback"
      )
    ).toMatch(/exceeds the maximum capacity/i);

    expect(
      mapReservationDbError(
        {
          code: "23P01",
          message:
            "Check-in window on room 101 collides with booking ABCD2345 (starts/holds until 2026-12-20)",
        },
        "fallback"
      )
    ).toContain("ABCD2345");

    expect(
      mapReservationDbError(
        {
          code: "23P01",
          message:
            "Room 101 is currently occupied by overdue reservation ZXYW9876 (not yet checked out)",
        },
        "fallback"
      )
    ).toContain("ZXYW9876");

    expect(
      mapReservationDbError(
        { message: "Room 101 is not ready for check-in (current status: dirty)" },
        "fallback"
      )
    ).toMatch(/must be available/i);
  });
});
