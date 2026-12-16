import { describe, expect, it } from "vitest";
import { sanitizeNextPath } from "@/lib/auth/next-path";
import { mapReservationDbError } from "@/lib/reservations/errors";
import {
  canCheckInOrOutReservation,
  canOverrideCheckInRules,
  canViewDailyRegister,
  canViewRoomOccupancy,
  canViewStayGuests,
} from "@/lib/reservations/permissions";
import {
  checkInReservationSchema,
  checkOutReservationSchema,
  staySettingsSchema,
  updateStayGuestsSchema,
} from "@/lib/validation/reservations";

describe("Slice 2c-1 permissions, next-path, errors, and schemas", () => {
  it("allows /reservations/register in sanitizeNextPath and rejects invalid subpaths", () => {
    expect(sanitizeNextPath("/reservations/register")).toBe(
      "/reservations/register"
    );
    expect(sanitizeNextPath("/reservations/register/extra")).toBeNull();
    expect(sanitizeNextPath("//evil.com/reservations/register")).toBeNull();
  });

  it("enforces role permissions for register, check-in/out, stay guests, overrides, and occupancy", () => {
    expect(canViewDailyRegister("owner")).toBe(true);
    expect(canViewDailyRegister("org_admin")).toBe(true);
    expect(canViewDailyRegister("property_manager")).toBe(true);
    expect(canViewDailyRegister("front_desk")).toBe(true);
    expect(canViewDailyRegister("accounting")).toBe(false);
    expect(canViewDailyRegister("housekeeping")).toBe(false);

    expect(canViewStayGuests("front_desk")).toBe(true);
    expect(canViewStayGuests("accounting")).toBe(false);
    expect(canViewStayGuests("housekeeping")).toBe(false);

    expect(canCheckInOrOutReservation("front_desk")).toBe(true);
    expect(canCheckInOrOutReservation("accounting")).toBe(false);
    expect(canCheckInOrOutReservation("housekeeping")).toBe(false);

    expect(canOverrideCheckInRules("owner")).toBe(true);
    expect(canOverrideCheckInRules("org_admin")).toBe(true);
    expect(canOverrideCheckInRules("property_manager")).toBe(true);
    expect(canOverrideCheckInRules("front_desk")).toBe(false);

    expect(canViewRoomOccupancy("housekeeping")).toBe(true);
    expect(canViewRoomOccupancy("accounting")).toBe(true);
  });

  it("maps 2c-1 database error messages into plain hotel staff messages", () => {
    expect(
      mapReservationDbError(
        {
          code: "23P01",
          message: "Check-in collides with booking ZX987654",
        },
        "Fallback"
      )
    ).toContain("collides with reservation ZX987654");

    expect(
      mapReservationDbError(
        { code: "23514", message: "at least one active adult is required" },
        "Fallback"
      )
    ).toBe("Each room must keep at least one active adult guest.");

    expect(
      mapReservationDbError(
        { code: "P0001", message: "Override reason is required" },
        "Fallback"
      )
    ).toBe("An override reason is required for this option.");
  });

  it("validates override reasons, adult/child room assignment bounds, stay guest clears, and checkout schemas", () => {
    const missingReason = checkInReservationSchema.safeParse({
      reservationId: "00000000-0000-4000-8000-000000000001",
      idempotencyKey: "ci-key-00000000-0000-4000-8000-000000000001",
      allowDirtyOverride: true,
      roomAssignments: [],
    });
    expect(missingReason.success).toBe(false);

    const pairedIdMismatch = updateStayGuestsSchema.safeParse({
      reservationRoomId: "00000000-0000-4000-8000-000000000002",
      guests: [
        {
          fullName: "Meera Nair",
          guestKind: "adult",
          isActive: true,
          idType: "aadhaar",
          idLast4: null,
        },
      ],
    });
    expect(pairedIdMismatch.success).toBe(false);

    const validClear = updateStayGuestsSchema.safeParse({
      reservationRoomId: "00000000-0000-4000-8000-000000000002",
      guests: [
        {
          id: "00000000-0000-4000-8000-000000000003",
          fullName: "Meera Nair",
          guestKind: "adult",
          isActive: true,
          idType: null,
          idLast4: null,
        },
      ],
    });
    expect(validClear.success).toBe(true);

    expect(
      checkOutReservationSchema.safeParse({
        reservationId: "00000000-0000-4000-8000-000000000001",
        idempotencyKey: "co-key-00000000-0000-4000-8000-000000000001",
      }).success
    ).toBe(true);

    expect(
      staySettingsSchema.safeParse({
        stayPolicy: "rolling_24h",
        turnaroundMinutes: 30,
        releaseRoomOnEarlyCheckout: true,
      }).success
    ).toBe(true);
  });
});
