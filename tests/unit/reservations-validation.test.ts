import { describe, expect, it } from "vitest";
import {
  RESERVATION_CODE_REGEX,
  cancelReservationSchema,
  checkInReservationSchema,
  checkOutReservationSchema,
  createReservationSchema,
  guestIdentitySchema,
  guestSchema,
  markNoShowSchema,
  stayGuestInputSchema,
  staySettingsSchema,
  updateStayGuestsSchema,
} from "@/lib/validation/reservations";
import {
  canCheckInOrOutReservation,
  canOverrideCheckInRules,
  canViewDailyRegister,
  canViewRoomOccupancy,
  canViewStayGuests,
} from "@/lib/reservations/permissions";

const ROOM_1 = "00000000-0000-4000-8000-000000000001";
const ROOM_2 = "00000000-0000-4000-8000-000000000002";
const GUEST_1 = "00000000-0000-4000-8000-000000000010";
const RES_1 = "00000000-0000-4000-8000-000000000020";

describe("Phase 2b-1 Reservation & Guest Zod Schemas", () => {
  it("normalizes empty guest fields to null and enforces Indian +91 / international mobile rules", () => {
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
      expect(ok.data.mobile).toBe("+919876543210");
      expect(ok.data.email).toBeNull();
      expect(ok.data.city).toBeNull();
      expect(ok.data.companyName).toBeNull();
      expect(ok.data.notes).toBe("Late arrival");
    }

    const EXPECTED_MOBILE_ERR =
      "Enter a 10-digit Indian mobile number starting with 6, 7, 8 or 9, or an international number starting with +";

    // Valid forms with spaces, dashes, leading 0, 91, +91, and +44
    for (const [input, expected] of [
      ["6876543210", "+916876543210"],
      ["78765-43210", "+917876543210"],
      ["0 88765-43210", "+918876543210"],
      ["91 98765 43210", "+919876543210"],
      ["9198765432", "+919198765432"],
      ["+91 98765-43210", "+919876543210"],
      ["+44 7700-900077", "+447700900077"],
      ["+44123456", "+44123456"],
    ]) {
      const res = guestSchema.safeParse({
        fullName: "Guest A",
        mobile: input,
        email: null,
        city: null,
        companyName: null,
        notes: null,
      });
      expect(res.success, `expected ${input} to succeed`).toBe(true);
      if (res.success) expect(res.data.mobile).toBe(expected);
    }

    // Rejected forms: 9 digits, 11 digits, starts with 5, wrong-length +91, intl without +, short +44, letters
    for (const badInput of [
      "987654321",
      "98765432101",
      "05876543210",
      "5876543210",
      "+91 58765-43210",
      "91 5876543210",
      "+91 987654321",
      "+91 98765432101",
      "44 7700 900077",
      "+44 12345",
      "98765abc10",
      "+44 7700 abcdef",
      "abcdefghij",
      "+91 -- ()",
    ]) {
      const bad = guestSchema.safeParse({
        fullName: "Guest A",
        mobile: badInput,
        email: null,
        city: null,
        companyName: null,
        notes: null,
      });
      expect(bad.success, `expected ${badInput} to fail`).toBe(false);
      if (!bad.success) {
        expect(bad.error.issues[0]?.message).toBe(EXPECTED_MOBILE_ERR);
      }
    }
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

  it("validates 2c-1 check-in, stay guest ID pair rules, overrides, update_stay_guests, and checkout schemas", () => {
    expect(
      stayGuestInputSchema.safeParse({
        fullName: "Ravi Menon",
        guestKind: "adult",
        isPrimary: true,
        idType: "aadhaar",
        idLast4: "4821",
      }).success
    ).toBe(true);

    // Mismatched ID pair rejected
    expect(
      stayGuestInputSchema.safeParse({
        fullName: "Ravi Menon",
        guestKind: "adult",
        isPrimary: false,
        idType: "passport",
        idLast4: null,
      }).success
    ).toBe(false);

    // Primary guest cannot be child
    expect(
      stayGuestInputSchema.safeParse({
        fullName: "Kid Menon",
        guestKind: "child",
        isPrimary: true,
      }).success
    ).toBe(false);

    // Check-in override requires non-empty reason
    expect(
      checkInReservationSchema.safeParse({
        reservationId: RES_1,
        idempotencyKey: "checkin-key-1234567890",
        allowDirtyOverride: true,
        overrideReason: "   ",
      }).success
    ).toBe(false);

    expect(
      checkInReservationSchema.safeParse({
        reservationId: RES_1,
        idempotencyKey: "checkin-key-1234567890",
        allowDirtyOverride: true,
        overrideReason: "VIP early check-in approved",
        roomAssignments: [
          {
            reservationRoomId: ROOM_1,
            adults: 2,
            children: 1,
            stayGuests: [
              {
                fullName: "Ravi Menon",
                guestKind: "adult",
                isPrimary: true,
                idType: "aadhaar",
                idLast4: "4821",
              },
              {
                fullName: "Meera Menon",
                guestKind: "adult",
                isPrimary: false,
              },
            ],
          },
        ],
      }).success
    ).toBe(true);

    // update_stay_guests requires at least one active adult
    expect(
      updateStayGuestsSchema.safeParse({
        reservationRoomId: ROOM_1,
        guests: [
          {
            fullName: "Child Only",
            guestKind: "child",
            isPrimary: false,
            isActive: true,
          },
        ],
      }).success
    ).toBe(false);

    // check-out validates UUID + 16..128 char idempotency key
    expect(
      checkOutReservationSchema.safeParse({
        reservationId: RES_1,
        idempotencyKey: "checkout-key-1234567890",
      }).success
    ).toBe(true);
    expect(
      checkOutReservationSchema.safeParse({
        reservationId: RES_1,
        idempotencyKey: "short",
      }).success
    ).toBe(false);

    // staySettingsSchema handles releaseRoomOnEarlyCheckout default and explicit true
    const sDef = staySettingsSchema.parse({
      stayPolicy: "rolling_24h",
      turnaroundMinutes: 30,
    });
    expect(sDef.releaseRoomOnEarlyCheckout).toBe(false);
    const sTrue = staySettingsSchema.parse({
      stayPolicy: "rolling_24h",
      turnaroundMinutes: 30,
      releaseRoomOnEarlyCheckout: true,
    });
    expect(sTrue.releaseRoomOnEarlyCheckout).toBe(true);
  });

  it("enforces 2c-1 role permissions across check-in/out, overrides, register, and room occupancy", () => {
    expect(canCheckInOrOutReservation("front_desk")).toBe(true);
    expect(canCheckInOrOutReservation("property_manager")).toBe(true);
    expect(canCheckInOrOutReservation("accounting")).toBe(false);
    expect(canCheckInOrOutReservation("housekeeping")).toBe(false);

    expect(canOverrideCheckInRules("front_desk")).toBe(false);
    expect(canOverrideCheckInRules("property_manager")).toBe(true);
    expect(canOverrideCheckInRules("org_admin")).toBe(true);
    expect(canOverrideCheckInRules("owner")).toBe(true);

    expect(canViewStayGuests("front_desk")).toBe(true);
    expect(canViewStayGuests("accounting")).toBe(false);
    expect(canViewStayGuests("housekeeping")).toBe(false);

    expect(canViewDailyRegister("front_desk")).toBe(true);
    expect(canViewDailyRegister("accounting")).toBe(false);
    expect(canViewDailyRegister("housekeeping")).toBe(false);

    expect(canViewRoomOccupancy("housekeeping")).toBe(true);
    expect(canViewRoomOccupancy("accounting")).toBe(true);
  });
});
