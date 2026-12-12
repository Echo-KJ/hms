import { describe, expect, it } from "vitest";
import { sanitizeNextPath } from "@/lib/auth/next-path";
import { formatTimestampInTimezone } from "@/lib/dates/format";
import { mapRoomsDbError } from "@/lib/rooms/errors";
import {
  formatPaiseToRupees,
  localDateTimeInZoneToUtcIso,
  paiseToRupeeInput,
  utcIsoToLocalDateAndTime,
} from "@/lib/rooms/format";

describe("Phase 2a Currency, Timezone, Redirect & Error Mapping Helpers", () => {
  it("formats paise to INR/currency strings and clean input strings", () => {
    expect(formatPaiseToRupees(450000, "INR")).toBe("₹4,500");
    expect(formatPaiseToRupees(450050, "INR")).toBe("₹4,500.50");
    expect(paiseToRupeeInput(450000)).toBe("4500");
    expect(paiseToRupeeInput(450050)).toBe("4500.50");
  });

  it("converts property-local date/time accurately across Asia/Kolkata and DST zones and formats 12-hour AM/PM", () => {
    const utcIst = localDateTimeInZoneToUtcIso(
      "2026-12-20",
      "14:00",
      "Asia/Kolkata"
    );
    expect(utcIst).toBe("2026-12-20T08:30:00.000Z");

    const roundTrip = utcIsoToLocalDateAndTime(utcIst!, "Asia/Kolkata");
    expect(roundTrip).toEqual({ date: "2026-12-20", time: "14:00" });

    // Formatted display includes 12-hour clock + am/pm in property timezone
    const formatted = formatTimestampInTimezone(utcIst!, "Asia/Kolkata");
    expect(formatted).toMatch(/02:00\s*pm/i);
    expect(formatted).toMatch(/IST|\+5:30/);

    // Non-existent calendar date (Feb 30) returns null
    expect(
      localDateTimeInZoneToUtcIso("2026-02-30", "10:00", "Asia/Kolkata")
    ).toBeNull();
  });

  it("allows /rooms and /rooms/types in sanitizeNextPath", () => {
    expect(sanitizeNextPath("/rooms")).toBe("/rooms");
    expect(sanitizeNextPath("/rooms/types")).toBe("/rooms/types");
  });

  it("maps database errors to clear user-facing strings", () => {
    expect(
      mapRoomsDbError(
        {
          code: "P0001",
          message:
            "Room status changed concurrently: expected dirty, current status is cleaning",
        },
        "fallback"
      )
    ).toBe("Someone already changed this room, please reload.");

    expect(
      mapRoomsDbError({ code: "23P01", message: "exclusion constraint" }, "fallback")
    ).toBe(
      "This room already has an active block covering part of that time window."
    );

    expect(
      mapRoomsDbError(
        { code: "P0001", message: "Cannot deactivate a room type while active rooms reference it" },
        "fallback"
      )
    ).toMatch(/while active rooms still use it/i);
  });
});
