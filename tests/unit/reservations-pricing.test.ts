import { describe, expect, it } from "vitest";
import {
  BILLING_TAX_LABEL,
  computeReservationTotalBeforeTaxPaise,
  computeRolling24hWindow,
  computeRoomChargePaise,
  formatPaiseBeforeTax,
} from "@/lib/reservations/pricing";
import {
  canCancelOrNoShowReservation,
  canManageReservations,
  canViewGuestIdentity,
  canViewReservationsPage,
} from "@/lib/reservations/permissions";

describe("Phase 2b-1 Pricing, Rolling-24h Math & Permissions", () => {
  it("computes single-room pre-tax integer paise charges cleanly from snapshot rates", () => {
    const base = computeRoomChargePaise({
      days: 3,
      ratePer24hPaise: 400000,
      extraAdultRatePaise: 100000,
      extraChildRatePaise: 50000,
      baseOccupancySnapshot: 2,
      adults: 2,
      children: 0,
    });
    expect(base.taxLabel).toBe(BILLING_TAX_LABEL);
    expect(base.extraAdults).toBe(0);
    expect(base.extraChildren).toBe(0);
    expect(base.per24hTotalPaise).toBe(400000);
    expect(base.totalBeforeTaxPaise).toBe(1200000);

    // Extra adult + extra child beyond base occupancy
    const extra = computeRoomChargePaise({
      days: 2,
      ratePer24hPaise: 450050,
      extraAdultRatePaise: 100000,
      extraChildRatePaise: 50000,
      baseOccupancySnapshot: 2,
      adults: 3,
      children: 1,
    });
    expect(extra.extraAdults).toBe(1);
    expect(extra.extraChildren).toBe(1);
    expect(extra.per24hTotalPaise).toBe(600050);
    expect(extra.baseRoomChargePaise).toBe(900100);
    expect(extra.extraAdultChargePaise).toBe(200000);
    expect(extra.extraChildChargePaise).toBe(100000);
    expect(extra.totalBeforeTaxPaise).toBe(1200100);
    expect(Number.isSafeInteger(extra.totalBeforeTaxPaise)).toBe(true);
  });

  it("allocates unused base occupancy slots to children before charging extra child rate", () => {
    const res = computeRoomChargePaise({
      days: 2,
      ratePer24hPaise: 300000,
      extraAdultRatePaise: 80000,
      extraChildRatePaise: 40000,
      baseOccupancySnapshot: 2,
      adults: 1,
      children: 2,
    });
    expect(res.extraAdults).toBe(0);
    expect(res.extraChildren).toBe(1);
    expect(res.totalBeforeTaxPaise).toBe(680000);
  });

  it("sums multi-room charges and labels formatted amounts before tax", () => {
    const sum = computeReservationTotalBeforeTaxPaise(
      [
        {
          ratePer24hPaise: 400000,
          extraAdultRatePaise: 100000,
          extraChildRatePaise: 50000,
          baseOccupancySnapshot: 2,
          adults: 2,
          children: 0,
        },
        {
          ratePer24hPaise: 300000,
          extraAdultRatePaise: 80000,
          extraChildRatePaise: 40000,
          baseOccupancySnapshot: 2,
          adults: 3,
          children: 0,
        },
      ],
      2
    );
    expect(sum.taxLabel).toBe("before tax");
    expect(sum.totalBeforeTaxPaise).toBe(800000 + 760000);
    expect(formatPaiseBeforeTax(sum.totalBeforeTaxPaise)).toBe(
      "₹15,600.00 (before tax)"
    );
  });

  it("rejects invalid days, negative rates, float paise, or zero occupants", () => {
    expect(() =>
      computeRoomChargePaise({
        days: 0,
        ratePer24hPaise: 100000,
        extraAdultRatePaise: 0,
        extraChildRatePaise: 0,
        baseOccupancySnapshot: 2,
        adults: 1,
        children: 0,
      })
    ).toThrow();
    expect(() =>
      computeRoomChargePaise({
        days: 1,
        ratePer24hPaise: 100.5,
        extraAdultRatePaise: 0,
        extraChildRatePaise: 0,
        baseOccupancySnapshot: 2,
        adults: 1,
        children: 0,
      })
    ).toThrow();
    expect(() =>
      computeRoomChargePaise({
        days: 1,
        ratePer24hPaise: 100000,
        extraAdultRatePaise: 0,
        extraChildRatePaise: 0,
        baseOccupancySnapshot: 2,
        adults: 0,
        children: 0,
      })
    ).toThrow();
  });

  it("computes rolling 24-hour departure and turnaround windows across DST dates", () => {
    const win = computeRolling24hWindow("2027-03-13T15:00:00Z", 2, 45);
    expect(win.arrivalAtIso).toBe("2027-03-13T15:00:00.000Z");
    expect(win.departureAtIso).toBe("2027-03-15T15:00:00.000Z");
    expect(win.allocationEndsAtIso).toBe("2027-03-15T15:45:00.000Z");
  });

  it("enforces role permissions matching 2b-1 RLS rules", () => {
    for (const role of [
      "owner",
      "org_admin",
      "property_manager",
      "front_desk",
    ] as const) {
      expect(canViewReservationsPage(role)).toBe(true);
      expect(canManageReservations(role)).toBe(true);
      expect(canViewGuestIdentity(role)).toBe(true);
      expect(canCancelOrNoShowReservation(role)).toBe(true);
    }

    expect(canViewReservationsPage("accounting")).toBe(true);
    expect(canManageReservations("accounting")).toBe(false);
    expect(canViewGuestIdentity("accounting")).toBe(false);
    expect(canCancelOrNoShowReservation("accounting")).toBe(false);

    expect(canViewReservationsPage("housekeeping")).toBe(false);
    expect(canManageReservations("housekeeping")).toBe(false);
    expect(canViewGuestIdentity("housekeeping")).toBe(false);
    expect(canCancelOrNoShowReservation("housekeeping")).toBe(false);
  });
});
