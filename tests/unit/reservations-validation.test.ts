import { describe, expect, it } from "vitest";
import {
  RESERVATION_CODE_REGEX,
  cancelReservationSchema,
  createReservationSchema,
  guestIdentitySchema,
  guestSchema,
  markNoShowSchema,
  staySettingsSchema,
} from "@/lib/validation/reservations";

const ROOM_1 = "00000000-0000-4000-8000-000000000001";
const ROOM_2 = "00000000-0000-4000-8000-000000000002";
const GUEST_1 = "00000000-0000-4000-8000-000000000010";
const RES_1 = "00000000-0000-4000-8000-000000000020";

describe("Phase 2b-1 Reservation & Guest Zod Schemas", () => {
  it("normalizes empty guest fields to null and validates mobile digits", () => {
    const ok = guestSchema.safeParse({
      fullName: "  Ananya Nair ",
      mobile: " +91 98765-43210 ",
      email: "  ",
      city: "",
      companyName: "   ",
      notes: "Late arrival",
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.fullName).toBe("Ananya Nair");
      expect(ok.data.email).toBeNull();
      expect(ok.data.city).toBeNull();
      expect(ok.data.companyName).toBeNull();
      expect(ok.data.notes).toBe("Late arrival");
    }

    const tooFewDigits = guestSchema.safeParse({
      fullName: "Test",
      mobile: "+91 -- ()",
      email: null,
      city: null,
      companyName: null,
      notes: null,
    });
    expect(tooFewDigits.success).toBe(false);
  });

  it("restricts guest identities to allowed idType and strictly 4 alphanumeric characters", () => {
    const ok = guestIdentitySchema.safeParse({
      idType: "aadhaar",
      idLast4: "ab12",
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.idLast4).toBe("AB12");
    }

    expect(
      guestIdentitySchema.safeParse({
        idType: "aadhaar",
        idLast4: "123456789012",
      }).success
    ).toBe(false);

    expect(
      guestIdentitySchema.safeParse({
        idType: "aadhaar",
        idLast4: "12-4",
      }).success
    ).toBe(false);
  });

  it("validates createReservationSchema room uniqueness, day bounds, and idempotency key length", () => {
    const valid = createReservationSchema.safeParse({
      guestId: GUEST_1,
      bookingSource: "phone",
      arrivalAt: "2026-12-20T09:30:00Z",
      days: "2",
      rooms: [{ roomId: ROOM_1, adults: 2, children: 1 }],
      idempotencyKey: "res-idemp-1234567890",
      specialRequests: "",
      internalNotes: "Early check-in requested",
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.days).toBe(2);
      expect(valid.data.specialRequests).toBeNull();
    }

    const dupRoom = createReservationSchema.safeParse({
      guestId: GUEST_1,
      bookingSource: "walk_in",
      arrivalAt: "2026-12-20T09:30:00Z",
      days: 1,
      rooms: [
        { roomId: ROOM_1, adults: 1, children: 0 },
        { roomId: ROOM_1, adults: 1, children: 0 },
      ],
      idempotencyKey: "res-idemp-1234567890",
      specialRequests: "",
      internalNotes: "",
    });
    expect(dupRoom.success).toBe(false);

    const shortKey = createReservationSchema.safeParse({
      guestId: GUEST_1,
      bookingSource: "phone",
      arrivalAt: "2026-12-20T09:30:00Z",
      days: 1,
      rooms: [{ roomId: ROOM_2, adults: 2, children: 0 }],
      idempotencyKey: "too-short",
      specialRequests: "",
      internalNotes: "",
    });
    expect(shortKey.success).toBe(false);
  });

  it("requires non-empty cancel reason and validates no-show and stay policy settings", () => {
    expect(
      cancelReservationSchema.safeParse({
        reservationId: RES_1,
        reason: "   ",
      }).success
    ).toBe(false);

    expect(
      cancelReservationSchema.safeParse({
        reservationId: RES_1,
        reason: "Flight cancelled",
      }).success
    ).toBe(true);

    const ns = markNoShowSchema.safeParse({
      reservationId: RES_1,
      reason: "   ",
    });
    expect(ns.success).toBe(true);
    if (ns.success) {
      expect(ns.data.reason).toBeNull();
    }

    expect(
      staySettingsSchema.safeParse({
        stayPolicy: "rolling_24h",
        turnaroundMinutes: 45,
      }).success
    ).toBe(true);
    expect(
      staySettingsSchema.safeParse({
        stayPolicy: "fixed_checkout",
        turnaroundMinutes: 0,
      }).success
    ).toBe(false);
    expect(
      staySettingsSchema.safeParse({
        stayPolicy: "rolling_24h",
        turnaroundMinutes: 241,
      }).success
    ).toBe(false);
  });

  it("checks readable reservation code pattern excludes 0/O/1/I/L", () => {
    expect(RESERVATION_CODE_REGEX.test("ABCDEF23")).toBe(true);
    expect(RESERVATION_CODE_REGEX.test("ABCD0123")).toBe(false);
    expect(RESERVATION_CODE_REGEX.test("ABCDOEIL")).toBe(false);
  });
});
