import { describe, expect, it } from "vitest";
import { mapReservationDbError } from "@/lib/reservations/errors";

describe("Phase 3a-1 billing error mapping", () => {
  it("maps the front desk charge limit error to the required plain message", () => {
    expect(
      mapReservationDbError(
        {
          code: "42501",
          message:
            "Charge total (55000 paise) exceeds front desk limit (50000 paise); manager approval required",
        },
        "Fallback"
      )
    ).toBe("This charge is above the front desk limit. A manager must add it.");
  });
});
